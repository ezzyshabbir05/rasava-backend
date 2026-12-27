use axum::extract::{Path, Query, State};
use axum::Json;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::auth::TenantUser;
use crate::db::begin_tenant_tx;
use crate::domain::new_id;
use crate::error::{AppError, AppResult};
use crate::routes::reports::parse_ist_date_range;
use crate::state::AppState;

// =====================================================================
// Pure Math Helpers (Unit-Testable)
// =====================================================================

/// Computes moving weighted-average cost (in milli-paise per 1 base unit).
/// `existing_stock_th` and `added_base_th` are thousandths of base unit.
/// `added_cost_minor` is total cost in paise for the added batch (excluding GST if net).
pub fn compute_weighted_avg_cost_milli_paise(
    existing_stock_th: i64,
    existing_avg_mp: i64,
    added_base_th: i64,
    added_cost_minor: i64,
) -> i64 {
    if added_base_th <= 0 {
        return existing_avg_mp.max(0);
    }
    let added_unit_mp = ((added_cost_minor as i128 * 1_000_000) / added_base_th as i128).max(0);
    if existing_stock_th <= 0 {
        return added_unit_mp as i64;
    }
    let total_stock = existing_stock_th as i128 + added_base_th as i128;
    let existing_val = (existing_stock_th as i128 * existing_avg_mp as i128) / 1000;
    let new_val = existing_val + (added_cost_minor as i128 * 1000);
    ((new_val * 1000) / total_stock).max(0) as i64
}

/// Calculates effective consumption in base-unit thousandths accounting for trim/wastage %.
pub fn effective_ingredient_qty_th(qty_th: i64, wastage_pct_bps: i32) -> i64 {
    let bps = wastage_pct_bps.clamp(0, 9000) as i128;
    // Gross required = net_qty / (1 - wastage_pct)
    let denom = 10_000 - bps;
    ((qty_th as i128 * 10_000 + denom / 2) / denom) as i64
}

/// Calculates cost in paise (minor units) for `qty_th` thousandths at `avg_unit_cost_milli_paise`.
pub fn cost_minor_from_milli_paise(qty_th: i64, avg_unit_cost_milli_paise: i64) -> i64 {
    if qty_th <= 0 || avg_unit_cost_milli_paise <= 0 {
        return 0;
    }
    ((qty_th as i128 * avg_unit_cost_milli_paise as i128 + 500_000) / 1_000_000) as i64
}

pub(crate) async fn bump_inventory_cursor(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
) -> AppResult<i64> {
    let v: i64 = sqlx::query_scalar(
        "UPDATE outlet_sync_cursors SET inventory_version = inventory_version + 1 WHERE outlet_id = $1 RETURNING inventory_version",
    )
    .bind(outlet_id)
    .fetch_optional(&mut **tx)
    .await?
    .unwrap_or(1);
    Ok(v)
}

// =====================================================================
// DTOs
// =====================================================================

#[derive(Debug, Serialize, FromRow)]
pub struct RawMaterialDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub sku: Option<String>,
    pub name: String,
    pub category: String,
    pub base_unit_code: String,
    pub purchase_unit_code: String,
    pub purchase_to_base_factor_th: i64,
    pub current_stock_thousandths: i64,
    pub par_level_thousandths: i64,
    pub reorder_level_thousandths: i64,
    pub avg_unit_cost_milli_paise: i64,
    pub last_purchase_cost_minor: i64,
    pub is_active: bool,
    pub version: i64,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct UpsertRawMaterialReq {
    pub id: Option<Uuid>,
    pub sku: Option<String>,
    pub name: String,
    pub category: Option<String>,
    pub base_unit_code: String,
    pub purchase_unit_code: Option<String>,
    pub purchase_to_base_factor_th: Option<i64>,
    pub par_level_thousandths: Option<i64>,
    pub reorder_level_thousandths: Option<i64>,
    pub avg_unit_cost_milli_paise: Option<i64>,
    pub opening_stock_thousandths: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct AdjustStockReq {
    pub quantity_delta_thousandths: i64,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RecipeIngredientInput {
    pub raw_material_id: Uuid,
    pub quantity_thousandths: i64,
    pub wastage_pct_bps: Option<i32>,
}

#[derive(Debug, Deserialize)]
pub struct UpsertRecipeReq {
    pub menu_item_id: Option<Uuid>,
    pub menu_item_variation_id: Option<Uuid>,
    pub addon_item_id: Option<Uuid>,
    pub yield_quantity_thousandths: Option<i64>,
    pub notes: Option<String>,
    pub ingredients: Vec<RecipeIngredientInput>,
}

#[derive(Debug, Deserialize)]
pub struct CreateWastageReq {
    pub raw_material_id: Option<Uuid>,
    pub menu_item_id: Option<Uuid>,
    pub quantity_thousandths: i64,
    pub reason: String,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct StockCountItemInput {
    pub raw_material_id: Uuid,
    pub counted_qty_thousandths: i64,
}

#[derive(Debug, Deserialize)]
pub struct CreateStockCountReq {
    pub notes: Option<String>,
    pub items: Vec<StockCountItemInput>,
    #[serde(default)]
    pub post_immediately: bool,
}

#[derive(Debug, Deserialize)]
pub struct TransferItemInput {
    pub raw_material_id: Uuid,
    pub target_material_id: Option<Uuid>,
    pub quantity_thousandths: i64,
}

#[derive(Debug, Deserialize)]
pub struct CreateTransferReq {
    pub from_outlet_id: Uuid,
    pub to_outlet_id: Uuid,
    pub notes: Option<String>,
    pub items: Vec<TransferItemInput>,
}

#[derive(Debug, Deserialize)]
pub struct StockQuery {
    pub low_stock_only: Option<bool>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub limit: Option<i64>,
}

// =====================================================================
// Raw Materials
// =====================================================================

pub async fn list_raw_materials(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<StockQuery>,
) -> AppResult<Json<Vec<RawMaterialDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows = sqlx::query_as::<_, RawMaterialDto>(
        r#"
        SELECT
          id, outlet_id, sku, name, category, base_unit_code, purchase_unit_code,
          purchase_to_base_factor_th, current_stock_thousandths, par_level_thousandths,
          reorder_level_thousandths, avg_unit_cost_milli_paise, last_purchase_cost_minor,
          is_active, version, updated_at
        FROM raw_materials
        WHERE outlet_id = $1 AND is_active = TRUE
          AND ($2 = FALSE OR current_stock_thousandths <= reorder_level_thousandths)
        ORDER BY category ASC, name ASC
        "#,
    )
    .bind(outlet_id)
    .bind(q.low_stock_only.unwrap_or(false))
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn upsert_raw_material(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<UpsertRawMaterialReq>,
) -> AppResult<Json<RawMaterialDto>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can manage inventory."));
    }
    let name = req.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("INVALID_NAME", "Material name is required."));
    }
    let base_unit = req.base_unit_code.trim().to_ascii_lowercase();
    let purch_unit = req
        .purchase_unit_code
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| base_unit.clone());
    let factor = req.purchase_to_base_factor_th.unwrap_or(1000).max(1);
    let id = req.id.unwrap_or_else(new_id);
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let next_ver = bump_inventory_cursor(&mut tx, outlet_id).await?;

    let is_new = req.id.is_none();
    let opening = req.opening_stock_thousandths.unwrap_or(0);
    let row = sqlx::query_as::<_, RawMaterialDto>(
        r#"
        INSERT INTO raw_materials (
          id, tenant_id, outlet_id, sku, name, category, base_unit_code, purchase_unit_code,
          purchase_to_base_factor_th, current_stock_thousandths, par_level_thousandths,
          reorder_level_thousandths, avg_unit_cost_milli_paise, version
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
        ON CONFLICT (id) DO UPDATE SET
          sku                        = EXCLUDED.sku,
          name                       = EXCLUDED.name,
          category                   = EXCLUDED.category,
          base_unit_code             = EXCLUDED.base_unit_code,
          purchase_unit_code         = EXCLUDED.purchase_unit_code,
          purchase_to_base_factor_th = EXCLUDED.purchase_to_base_factor_th,
          par_level_thousandths      = EXCLUDED.par_level_thousandths,
          reorder_level_thousandths  = EXCLUDED.reorder_level_thousandths,
          avg_unit_cost_milli_paise  = COALESCE($15, raw_materials.avg_unit_cost_milli_paise),
          version                    = EXCLUDED.version
        RETURNING
          id, outlet_id, sku, name, category, base_unit_code, purchase_unit_code,
          purchase_to_base_factor_th, current_stock_thousandths, par_level_thousandths,
          reorder_level_thousandths, avg_unit_cost_milli_paise, last_purchase_cost_minor,
          is_active, version, updated_at
        "#,
    )
    .bind(id)
    .bind(user.tenant_id)
    .bind(outlet_id)
    .bind(req.sku.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(name)
    .bind(req.category.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("General"))
    .bind(&base_unit)
    .bind(&purch_unit)
    .bind(factor)
    .bind(if is_new { opening } else { 0 })
    .bind(req.par_level_thousandths.unwrap_or(0).max(0))
    .bind(req.reorder_level_thousandths.unwrap_or(0).max(0))
    .bind(req.avg_unit_cost_milli_paise.unwrap_or(0).max(0))
    .bind(next_ver)
    .bind(req.avg_unit_cost_milli_paise)
    .fetch_one(&mut *tx)
    .await?;

    if is_new && opening != 0 {
        sqlx::query(
            "INSERT INTO stock_movements (tenant_id, outlet_id, raw_material_id, movement_type, quantity_delta_thousandths, cost_minor, reference_type, notes, actor_name) VALUES ($1, $2, $3, 'MANUAL_ADJ', $4, $5, 'OPENING', 'Opening stock', $6)",
        )
        .bind(user.tenant_id)
        .bind(outlet_id)
        .bind(row.id)
        .bind(opening)
        .bind(cost_minor_from_milli_paise(opening.abs(), row.avg_unit_cost_milli_paise))
        .bind(user.role.as_str())
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;
    state.notify_outlet(outlet_id, "INVENTORY_UPDATED");
    Ok(Json(row))
}

pub async fn adjust_raw_material_stock(
    State(state): State<AppState>,
    user: TenantUser,
    Path((outlet_id, mat_id)): Path<(Uuid, Uuid)>,
    Json(req): Json<AdjustStockReq>,
) -> AppResult<Json<RawMaterialDto>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can adjust stock."));
    }
    if req.quantity_delta_thousandths == 0 {
        return Err(AppError::bad_request("INVALID_DELTA", "Adjustment cannot be zero."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let next_ver = bump_inventory_cursor(&mut tx, outlet_id).await?;
    let row = sqlx::query_as::<_, RawMaterialDto>(
        r#"
        UPDATE raw_materials
        SET current_stock_thousandths = current_stock_thousandths + $3, version = $4
        WHERE id = $1 AND outlet_id = $2
        RETURNING
          id, outlet_id, sku, name, category, base_unit_code, purchase_unit_code,
          purchase_to_base_factor_th, current_stock_thousandths, par_level_thousandths,
          reorder_level_thousandths, avg_unit_cost_milli_paise, last_purchase_cost_minor,
          is_active, version, updated_at
        "#,
    )
    .bind(mat_id)
    .bind(outlet_id)
    .bind(req.quantity_delta_thousandths)
    .bind(next_ver)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        "INSERT INTO stock_movements (tenant_id, outlet_id, raw_material_id, movement_type, quantity_delta_thousandths, cost_minor, reference_type, notes, actor_name) VALUES ($1, $2, $3, 'MANUAL_ADJ', $4, $5, 'MANUAL', $6, $7)",
    )
    .bind(user.tenant_id)
    .bind(outlet_id)
    .bind(mat_id)
    .bind(req.quantity_delta_thousandths)
    .bind(cost_minor_from_milli_paise(req.quantity_delta_thousandths.abs(), row.avg_unit_cost_milli_paise))
    .bind(req.notes.as_deref().unwrap_or("Manual adjustment"))
    .bind(user.role.as_str())
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;
    state.notify_outlet(outlet_id, "INVENTORY_UPDATED");
    Ok(Json(row))
}

pub async fn list_stock_movements(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<StockQuery>,
) -> AppResult<Json<Vec<Value>>> {
    let limit = q.limit.unwrap_or(150).clamp(1, 500);
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, Uuid, String, String, i64, i64, String, String, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT sm.id, sm.raw_material_id, rm.name, sm.movement_type,
               sm.quantity_delta_thousandths, sm.cost_minor,
               sm.reference_type, sm.notes, sm.actor_name, sm.created_at
        FROM stock_movements sm
        JOIN raw_materials rm ON rm.id = sm.raw_material_id
        WHERE sm.outlet_id = $1
        ORDER BY sm.created_at DESC
        LIMIT $2
        "#,
    )
    .bind(outlet_id)
    .bind(limit)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    let out = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.0, "raw_material_id": r.1, "material_name": r.2, "movement_type": r.3,
                "quantity_delta_thousandths": r.4, "cost_minor": r.5,
                "reference_type": r.6, "notes": r.7, "actor_name": r.8, "created_at": r.9,
            })
        })
        .collect();
    Ok(Json(out))
}

// =====================================================================
// Recipes / BOM
// =====================================================================

pub async fn list_recipes(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let headers: Vec<(Uuid, Option<Uuid>, Option<Uuid>, Option<Uuid>, i64, String, i64, Option<String>, Option<i64>, Option<String>)> = sqlx::query_as(
        r#"
        SELECT r.id, r.menu_item_id, r.menu_item_variation_id, r.addon_item_id,
               r.yield_quantity_thousandths, r.notes, r.version,
               COALESCE(mi.name, iv.name, ai.name) AS target_name,
               COALESCE(mi.base_price_minor, iv.price_minor, ai.price_minor) AS selling_price_minor,
               CASE
                 WHEN r.menu_item_id IS NOT NULL THEN 'ITEM'
                 WHEN r.menu_item_variation_id IS NOT NULL THEN 'VARIATION'
                 ELSE 'ADDON'
               END AS target_type
        FROM recipes r
        LEFT JOIN menu_items mi ON mi.id = r.menu_item_id
        LEFT JOIN menu_item_variations iv ON iv.id = r.menu_item_variation_id
        LEFT JOIN addon_items ai ON ai.id = r.addon_item_id
        WHERE r.outlet_id = $1 AND r.is_active = TRUE
        ORDER BY target_name ASC
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;

    let ings: Vec<(Uuid, Uuid, String, String, i64, i32, i64)> = sqlx::query_as(
        r#"
        SELECT ri.recipe_id, ri.raw_material_id, rm.name, rm.base_unit_code,
               ri.quantity_thousandths, ri.wastage_pct_bps, rm.avg_unit_cost_milli_paise
        FROM recipe_ingredients ri
        JOIN raw_materials rm ON rm.id = ri.raw_material_id
        WHERE ri.outlet_id = $1
        ORDER BY rm.name ASC
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    let mut ing_map: std::collections::HashMap<Uuid, Vec<Value>> = std::collections::HashMap::new();
    let mut cost_map: std::collections::HashMap<Uuid, i64> = std::collections::HashMap::new();
    for (rid, mid, mname, unit, qty, waste, avg_mp) in ings {
        let eff_qty = effective_ingredient_qty_th(qty, waste);
        let line_cost = cost_minor_from_milli_paise(eff_qty, avg_mp);
        *cost_map.entry(rid).or_insert(0) += line_cost;
        ing_map.entry(rid).or_default().push(json!({
            "raw_material_id": mid,
            "material_name": mname,
            "base_unit_code": unit,
            "quantity_thousandths": qty,
            "wastage_pct_bps": waste,
            "effective_qty_thousandths": eff_qty,
            "line_cost_minor": line_cost,
        }));
    }

    let out = headers
        .into_iter()
        .map(|h| {
            let total_cost = cost_map.get(&h.0).copied().unwrap_or(0);
            let selling = h.8.unwrap_or(0);
            let margin = selling - total_cost;
            let food_cost_pct = if selling > 0 { (total_cost as f64 * 100.0 / selling as f64 * 10.0).round() / 10.0 } else { 0.0 };
            json!({
                "id": h.0,
                "menu_item_id": h.1,
                "menu_item_variation_id": h.2,
                "addon_item_id": h.3,
                "yield_quantity_thousandths": h.4,
                "notes": h.5,
                "version": h.6,
                "target_name": h.7,
                "selling_price_minor": selling,
                "target_type": h.9,
                "recipe_cost_minor": total_cost,
                "gross_margin_minor": margin,
                "food_cost_pct": food_cost_pct,
                "ingredients": ing_map.remove(&h.0).unwrap_or_default(),
            })
        })
        .collect();
    Ok(Json(out))
}

pub async fn upsert_recipe(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<UpsertRecipeReq>,
) -> AppResult<Json<Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can edit recipes."));
    }
    let targets = usize::from(req.menu_item_id.is_some())
        + usize::from(req.menu_item_variation_id.is_some())
        + usize::from(req.addon_item_id.is_some());
    if targets != 1 {
        return Err(AppError::bad_request("INVALID_TARGET", "Provide exactly one of menu_item_id, menu_item_variation_id, or addon_item_id."));
    }
    if req.ingredients.is_empty() {
        return Err(AppError::bad_request("EMPTY_RECIPE", "Add at least one raw material ingredient."));
    }

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let next_ver = bump_inventory_cursor(&mut tx, outlet_id).await?;

    let existing_id: Option<Uuid> = sqlx::query_scalar(
        r#"
        SELECT id FROM recipes
        WHERE outlet_id = $1 AND is_active = TRUE
          AND (
            ($2::uuid IS NOT NULL AND menu_item_id = $2)
            OR ($3::uuid IS NOT NULL AND menu_item_variation_id = $3)
            OR ($4::uuid IS NOT NULL AND addon_item_id = $4)
          )
        LIMIT 1
        "#,
    )
    .bind(outlet_id)
    .bind(req.menu_item_id)
    .bind(req.menu_item_variation_id)
    .bind(req.addon_item_id)
    .fetch_optional(&mut *tx)
    .await?;

    let recipe_id = match existing_id {
        Some(eid) => {
            sqlx::query("UPDATE recipes SET yield_quantity_thousandths = $2, notes = $3, version = $4 WHERE id = $1")
                .bind(eid)
                .bind(req.yield_quantity_thousandths.unwrap_or(1000).max(1))
                .bind(req.notes.as_deref().unwrap_or(""))
                .bind(next_ver)
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM recipe_ingredients WHERE recipe_id = $1")
                .bind(eid)
                .execute(&mut *tx)
                .await?;
            eid
        }
        None => {
            let rid = new_id();
            sqlx::query(
                "INSERT INTO recipes (id, tenant_id, outlet_id, menu_item_id, menu_item_variation_id, addon_item_id, yield_quantity_thousandths, notes, version) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
            )
            .bind(rid)
            .bind(user.tenant_id)
            .bind(outlet_id)
            .bind(req.menu_item_id)
            .bind(req.menu_item_variation_id)
            .bind(req.addon_item_id)
            .bind(req.yield_quantity_thousandths.unwrap_or(1000).max(1))
            .bind(req.notes.as_deref().unwrap_or(""))
            .bind(next_ver)
            .execute(&mut *tx)
            .await?;
            rid
        }
    };

    for ing in &req.ingredients {
        if ing.quantity_thousandths <= 0 {
            continue;
        }
        sqlx::query(
            "INSERT INTO recipe_ingredients (tenant_id, outlet_id, recipe_id, raw_material_id, quantity_thousandths, wastage_pct_bps) VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(user.tenant_id)
        .bind(outlet_id)
        .bind(recipe_id)
        .bind(ing.raw_material_id)
        .bind(ing.quantity_thousandths)
        .bind(ing.wastage_pct_bps.unwrap_or(0).clamp(0, 9000))
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;
    state.notify_outlet(outlet_id, "INVENTORY_UPDATED");
    Ok(Json(json!({ "id": recipe_id, "version": next_ver })))
}

// =====================================================================
// Wastage Logs
// =====================================================================

pub async fn list_wastage(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, Option<String>, Option<String>, i64, String, i64, String, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT w.id, rm.name, mi.name, w.quantity_thousandths, w.reason, w.cost_minor, w.notes, w.actor_name, w.created_at
        FROM wastage_logs w
        LEFT JOIN raw_materials rm ON rm.id = w.raw_material_id
        LEFT JOIN menu_items mi ON mi.id = w.menu_item_id
        WHERE w.outlet_id = $1
        ORDER BY w.created_at DESC
        LIMIT 200
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0, "material_name": r.1, "item_name": r.2, "quantity_thousandths": r.3,
        "reason": r.4, "cost_minor": r.5, "notes": r.6, "actor_name": r.7, "created_at": r.8,
    })).collect()))
}

pub async fn create_wastage(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<CreateWastageReq>,
) -> AppResult<Json<Value>> {
    if req.quantity_thousandths <= 0 {
        return Err(AppError::bad_request("INVALID_QTY", "Wastage quantity must be positive."));
    }
    if req.raw_material_id.is_none() && req.menu_item_id.is_none() {
        return Err(AppError::bad_request("MISSING_TARGET", "Select a raw material or menu item."));
    }
    let reason = req.reason.trim().to_ascii_uppercase();
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let next_ver = bump_inventory_cursor(&mut tx, outlet_id).await?;
    let wid = new_id();
    let mut total_cost = 0i64;

    if let Some(mid) = req.raw_material_id {
        let avg_mp: i64 = sqlx::query_scalar(
            "UPDATE raw_materials SET current_stock_thousandths = current_stock_thousandths - $3, version = $4 WHERE id = $1 AND outlet_id = $2 RETURNING avg_unit_cost_milli_paise",
        )
        .bind(mid)
        .bind(outlet_id)
        .bind(req.quantity_thousandths)
        .bind(next_ver)
        .fetch_one(&mut *tx)
        .await?;
        let c = cost_minor_from_milli_paise(req.quantity_thousandths, avg_mp);
        total_cost += c;
        sqlx::query(
            "INSERT INTO stock_movements (tenant_id, outlet_id, raw_material_id, movement_type, quantity_delta_thousandths, cost_minor, reference_type, reference_id, notes, actor_name) VALUES ($1, $2, $3, 'WASTAGE', $4, $5, 'WASTAGE', $6, $7, $8)",
        )
        .bind(user.tenant_id).bind(outlet_id).bind(mid).bind(-req.quantity_thousandths).bind(c).bind(wid)
        .bind(req.notes.as_deref().unwrap_or(&reason)).bind(user.role.as_str())
        .execute(&mut *tx).await?;
    } else if let Some(item_id) = req.menu_item_id {
        let ings: Vec<(Uuid, i64, i32, i64)> = sqlx::query_as(
            r#"
            SELECT ri.raw_material_id, ri.quantity_thousandths, ri.wastage_pct_bps, rm.avg_unit_cost_milli_paise
            FROM recipes r
            JOIN recipe_ingredients ri ON ri.recipe_id = r.id
            JOIN raw_materials rm ON rm.id = ri.raw_material_id
            WHERE r.outlet_id = $1 AND r.menu_item_id = $2 AND r.is_active = TRUE
            "#,
        )
        .bind(outlet_id)
        .bind(item_id)
        .fetch_all(&mut *tx)
        .await?;
        for (mid, qty_per_unit, waste_bps, avg_mp) in ings {
            let eff_per_unit = effective_ingredient_qty_th(qty_per_unit, waste_bps);
            let deduct = ((eff_per_unit as i128 * req.quantity_thousandths as i128 + 500) / 1000) as i64;
            if deduct <= 0 { continue; }
            sqlx::query("UPDATE raw_materials SET current_stock_thousandths = current_stock_thousandths - $2, version = $3 WHERE id = $1")
                .bind(mid).bind(deduct).bind(next_ver).execute(&mut *tx).await?;
            let c = cost_minor_from_milli_paise(deduct, avg_mp);
            total_cost += c;
            sqlx::query(
                "INSERT INTO stock_movements (tenant_id, outlet_id, raw_material_id, movement_type, quantity_delta_thousandths, cost_minor, reference_type, reference_id, notes, actor_name) VALUES ($1, $2, $3, 'WASTAGE', $4, $5, 'WASTAGE_ITEM', $6, $7, $8)",
            )
            .bind(user.tenant_id).bind(outlet_id).bind(mid).bind(-deduct).bind(c).bind(wid)
            .bind(req.notes.as_deref().unwrap_or(&reason)).bind(user.role.as_str())
            .execute(&mut *tx).await?;
        }
    }

    sqlx::query(
        "INSERT INTO wastage_logs (id, tenant_id, outlet_id, raw_material_id, menu_item_id, quantity_thousandths, reason, cost_minor, notes, actor_name) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
    )
    .bind(wid).bind(user.tenant_id).bind(outlet_id).bind(req.raw_material_id).bind(req.menu_item_id)
    .bind(req.quantity_thousandths).bind(&reason).bind(total_cost).bind(req.notes.as_deref().unwrap_or("")).bind(user.role.as_str())
    .execute(&mut *tx).await?;

    tx.commit().await?;
    state.notify_outlet(outlet_id, "INVENTORY_UPDATED");
    Ok(Json(json!({ "id": wid, "cost_minor": total_cost })))
}

// =====================================================================
// Physical Stock Counts
// =====================================================================

pub async fn list_stock_counts(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, String, String, i64, String, String, Option<DateTime<Utc>>, DateTime<Utc>)> = sqlx::query_as(
        "SELECT id, count_number, status, variance_cost_minor, notes, counted_by, posted_at, created_at FROM stock_counts WHERE outlet_id = $1 ORDER BY created_at DESC LIMIT 100",
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0, "count_number": r.1, "status": r.2, "variance_cost_minor": r.3,
        "notes": r.4, "counted_by": r.5, "posted_at": r.6, "created_at": r.7,
    })).collect()))
}

pub async fn create_stock_count(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<CreateStockCountReq>,
) -> AppResult<Json<Value>> {
    if req.items.is_empty() {
        return Err(AppError::bad_request("EMPTY_COUNT", "Enter at least one counted material."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let cid = new_id();
    let count_seq: i64 = sqlx::query_scalar("SELECT COUNT(*)::bigint + 1 FROM stock_counts WHERE outlet_id = $1")
        .bind(outlet_id).fetch_one(&mut *tx).await?;
    let count_number = format!("SC-{count_seq:04}");
    let status = if req.post_immediately { "POSTED" } else { "DRAFT" };
    let next_ver = if req.post_immediately { Some(bump_inventory_cursor(&mut tx, outlet_id).await?) } else { None };

    sqlx::query(
        "INSERT INTO stock_counts (id, tenant_id, outlet_id, count_number, status, notes, counted_by, posted_at) VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $5 = 'POSTED' THEN now() ELSE NULL END)",
    )
    .bind(cid).bind(user.tenant_id).bind(outlet_id).bind(&count_number).bind(status)
    .bind(req.notes.as_deref().unwrap_or("")).bind(user.role.as_str())
    .execute(&mut *tx).await?;

    let mut total_var_cost = 0i64;
    for line in &req.items {
        let (sys_qty, avg_mp): (i64, i64) = sqlx::query_as(
            "SELECT current_stock_thousandths, avg_unit_cost_milli_paise FROM raw_materials WHERE id = $1 AND outlet_id = $2",
        )
        .bind(line.raw_material_id).bind(outlet_id).fetch_one(&mut *tx).await?;
        let var_qty = line.counted_qty_thousandths - sys_qty;
        let var_cost_abs = cost_minor_from_milli_paise(var_qty.abs(), avg_mp);
        let var_cost_signed = if var_qty < 0 { -var_cost_abs } else { var_cost_abs };
        total_var_cost += var_cost_signed;

        sqlx::query(
            "INSERT INTO stock_count_items (tenant_id, outlet_id, stock_count_id, raw_material_id, system_qty_thousandths, counted_qty_thousandths, variance_qty_thousandths, variance_cost_minor) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(user.tenant_id).bind(outlet_id).bind(cid).bind(line.raw_material_id)
        .bind(sys_qty).bind(line.counted_qty_thousandths).bind(var_qty).bind(var_cost_signed)
        .execute(&mut *tx).await?;

        if let Some(nv) = next_ver && var_qty != 0 {
            sqlx::query("UPDATE raw_materials SET current_stock_thousandths = $2, version = $3 WHERE id = $1")
                .bind(line.raw_material_id).bind(line.counted_qty_thousandths).bind(nv).execute(&mut *tx).await?;
            sqlx::query(
                "INSERT INTO stock_movements (tenant_id, outlet_id, raw_material_id, movement_type, quantity_delta_thousandths, cost_minor, reference_type, reference_id, notes, actor_name) VALUES ($1, $2, $3, 'STOCK_COUNT_ADJ', $4, $5, 'STOCK_COUNT', $6, $7, $8)",
            )
            .bind(user.tenant_id).bind(outlet_id).bind(line.raw_material_id).bind(var_qty).bind(var_cost_signed)
            .bind(cid).bind(&count_number).bind(user.role.as_str()).execute(&mut *tx).await?;
        }
    }

    sqlx::query("UPDATE stock_counts SET variance_cost_minor = $2 WHERE id = $1")
        .bind(cid).bind(total_var_cost).execute(&mut *tx).await?;
    tx.commit().await?;
    if next_ver.is_some() {
        state.notify_outlet(outlet_id, "INVENTORY_UPDATED");
    }
    Ok(Json(json!({ "id": cid, "count_number": count_number, "status": status, "variance_cost_minor": total_var_cost })))
}

// =====================================================================
// Inter-Outlet Stock Transfers
// =====================================================================

pub async fn list_transfers(
    State(state): State<AppState>,
    user: TenantUser,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, String, Uuid, String, Uuid, String, String, String, Option<DateTime<Utc>>, Option<DateTime<Utc>>, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT st.id, st.transfer_number, st.from_outlet_id, fo.trade_name, st.to_outlet_id,
               to_o.trade_name, st.status, st.notes, st.dispatched_at, st.received_at, st.created_at
        FROM stock_transfers st
        JOIN outlets fo ON fo.id = st.from_outlet_id
        JOIN outlets to_o ON to_o.id = st.to_outlet_id
        ORDER BY st.created_at DESC
        LIMIT 100
        "#,
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0, "transfer_number": r.1, "from_outlet_id": r.2, "from_outlet_name": r.3,
        "to_outlet_id": r.4, "to_outlet_name": r.5, "status": r.6, "notes": r.7,
        "dispatched_at": r.8, "received_at": r.9, "created_at": r.10,
    })).collect()))
}

pub async fn create_and_dispatch_transfer(
    State(state): State<AppState>,
    user: TenantUser,
    Json(req): Json<CreateTransferReq>,
) -> AppResult<Json<Value>> {
    if req.from_outlet_id == req.to_outlet_id {
        return Err(AppError::bad_request("SAME_OUTLET", "Source and destination outlets must differ."));
    }
    if req.items.is_empty() {
        return Err(AppError::bad_request("EMPTY_TRANSFER", "Add at least one item to transfer."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let tid = new_id();
    let seq: i64 = sqlx::query_scalar("SELECT COUNT(*)::bigint + 1 FROM stock_transfers").fetch_one(&mut *tx).await?;
    let tno = format!("TRF-{seq:04}");
    let nv = bump_inventory_cursor(&mut tx, req.from_outlet_id).await?;

    sqlx::query(
        "INSERT INTO stock_transfers (id, tenant_id, transfer_number, from_outlet_id, to_outlet_id, status, notes, created_by_name, dispatched_at) VALUES ($1, $2, $3, $4, $5, 'DISPATCHED', $6, $7, now())",
    )
    .bind(tid).bind(user.tenant_id).bind(&tno).bind(req.from_outlet_id).bind(req.to_outlet_id)
    .bind(req.notes.as_deref().unwrap_or("")).bind(user.role.as_str())
    .execute(&mut *tx).await?;

    for it in &req.items {
        if it.quantity_thousandths <= 0 { continue; }
        let (avg_mp, name, base_unit): (i64, String, String) = sqlx::query_as(
            "UPDATE raw_materials SET current_stock_thousandths = current_stock_thousandths - $3, version = $4 WHERE id = $1 AND outlet_id = $2 RETURNING avg_unit_cost_milli_paise, name, base_unit_code",
        )
        .bind(it.raw_material_id).bind(req.from_outlet_id).bind(it.quantity_thousandths).bind(nv)
        .fetch_one(&mut *tx).await?;
        let line_cost = cost_minor_from_milli_paise(it.quantity_thousandths, avg_mp);
        let tgt_mat_id = if let Some(explicit) = it.target_material_id {
            Some(explicit)
        } else {
            sqlx::query_scalar::<_, Uuid>(
                "SELECT id FROM raw_materials WHERE outlet_id = $1 AND lower(name) = lower($2) AND is_active = TRUE LIMIT 1",
            )
            .bind(req.to_outlet_id).bind(&name).fetch_optional(&mut *tx).await?
        };
        sqlx::query(
            "INSERT INTO stock_transfer_items (tenant_id, transfer_id, raw_material_id, target_material_id, quantity_thousandths, unit_cost_minor) VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(user.tenant_id).bind(tid).bind(it.raw_material_id).bind(tgt_mat_id).bind(it.quantity_thousandths).bind(line_cost)
        .execute(&mut *tx).await?;
        sqlx::query(
            "INSERT INTO stock_movements (tenant_id, outlet_id, raw_material_id, movement_type, quantity_delta_thousandths, cost_minor, reference_type, reference_id, notes, actor_name) VALUES ($1, $2, $3, 'TRANSFER_OUT', $4, $5, 'TRANSFER', $6, $7, $8)",
        )
        .bind(user.tenant_id).bind(req.from_outlet_id).bind(it.raw_material_id).bind(-it.quantity_thousandths).bind(line_cost).bind(tid)
        .bind(format!("{tno} ({base_unit})")).bind(user.role.as_str()).execute(&mut *tx).await?;
    }

    tx.commit().await?;
    state.notify_outlet(req.from_outlet_id, "INVENTORY_UPDATED");
    Ok(Json(json!({ "id": tid, "transfer_number": tno, "status": "DISPATCHED" })))
}

pub async fn receive_transfer(
    State(state): State<AppState>,
    user: TenantUser,
    Path(transfer_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let (to_outlet, tno, status): (Uuid, String, String) = sqlx::query_as(
        "SELECT to_outlet_id, transfer_number, status FROM stock_transfers WHERE id = $1",
    )
    .bind(transfer_id).fetch_one(&mut *tx).await?;
    if status != "DISPATCHED" {
        return Err(AppError::bad_request("INVALID_STATUS", "Only DISPATCHED transfers can be received."));
    }
    let nv = bump_inventory_cursor(&mut tx, to_outlet).await?;
    let items: Vec<(Uuid, Option<Uuid>, i64, i64)> = sqlx::query_as(
        "SELECT raw_material_id, target_material_id, quantity_thousandths, unit_cost_minor FROM stock_transfer_items WHERE transfer_id = $1",
    )
    .bind(transfer_id).fetch_all(&mut *tx).await?;

    for (src_mid, tgt_opt, qty_th, cost_minor) in items {
        let tgt_mid = match tgt_opt {
            Some(id) => id,
            None => {
                // Auto-create matching raw material at destination outlet if not present yet.
                let (name, cat, base_u, purch_u, factor, avg_mp): (String, String, String, String, i64, i64) = sqlx::query_as(
                    "SELECT name, category, base_unit_code, purchase_unit_code, purchase_to_base_factor_th, avg_unit_cost_milli_paise FROM raw_materials WHERE id = $1",
                )
                .bind(src_mid).fetch_one(&mut *tx).await?;
                let new_mid = new_id();
                sqlx::query(
                    "INSERT INTO raw_materials (id, tenant_id, outlet_id, name, category, base_unit_code, purchase_unit_code, purchase_to_base_factor_th, avg_unit_cost_milli_paise, version) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
                )
                .bind(new_mid).bind(user.tenant_id).bind(to_outlet).bind(name).bind(cat).bind(base_u).bind(purch_u).bind(factor).bind(avg_mp).bind(nv)
                .execute(&mut *tx).await?;
                new_mid
            }
        };
        let (cur_stock, cur_avg): (i64, i64) = sqlx::query_as(
            "SELECT current_stock_thousandths, avg_unit_cost_milli_paise FROM raw_materials WHERE id = $1",
        )
        .bind(tgt_mid).fetch_one(&mut *tx).await?;
        let new_avg = compute_weighted_avg_cost_milli_paise(cur_stock, cur_avg, qty_th, cost_minor);
        sqlx::query("UPDATE raw_materials SET current_stock_thousandths = current_stock_thousandths + $2, avg_unit_cost_milli_paise = $3, version = $4 WHERE id = $1")
            .bind(tgt_mid).bind(qty_th).bind(new_avg).bind(nv).execute(&mut *tx).await?;
        sqlx::query(
            "INSERT INTO stock_movements (tenant_id, outlet_id, raw_material_id, movement_type, quantity_delta_thousandths, cost_minor, reference_type, reference_id, notes, actor_name) VALUES ($1, $2, $3, 'TRANSFER_IN', $4, $5, 'TRANSFER', $6, $7, $8)",
        )
        .bind(user.tenant_id).bind(to_outlet).bind(tgt_mid).bind(qty_th).bind(cost_minor).bind(transfer_id).bind(&tno).bind(user.role.as_str())
        .execute(&mut *tx).await?;
    }

    sqlx::query("UPDATE stock_transfers SET status = 'RECEIVED', received_at = now() WHERE id = $1")
        .bind(transfer_id).execute(&mut *tx).await?;
    tx.commit().await?;
    state.notify_outlet(to_outlet, "INVENTORY_UPDATED");
    Ok(Json(json!({ "id": transfer_id, "status": "RECEIVED" })))
}

// =====================================================================
// COGS, Valuation & Margin Reports
// =====================================================================

pub async fn get_cogs_report(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<StockQuery>,
) -> AppResult<Json<Value>> {
    let (from_s, to_s, start, end) = parse_ist_date_range(q.from.as_deref(), q.to.as_deref(), Utc::now())?;
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;

    let net_sales_minor: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(grand_total_minor - tax_minor), 0)::bigint FROM invoices WHERE outlet_id = $1 AND status <> 'CANCELLED' AND invoice_type <> 'CREDIT_NOTE' AND created_at >= $2 AND created_at < $3",
    )
    .bind(outlet_id).bind(start).bind(end).fetch_one(&mut *tx).await?;

    let mv_rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT movement_type, COALESCE(SUM(cost_minor), 0)::bigint FROM stock_movements WHERE outlet_id = $1 AND created_at >= $2 AND created_at < $3 GROUP BY movement_type",
    )
    .bind(outlet_id).bind(start).bind(end).fetch_all(&mut *tx).await?;
    tx.commit().await?;

    let mut map = std::collections::HashMap::new();
    for (k, v) in mv_rows { map.insert(k, v); }
    let purchases = map.get("PURCHASE_GRN").copied().unwrap_or(0);
    let theoretical_cogs = (map.get("SALE_DEDUCTION").copied().unwrap_or(0) - map.get("REFUND_REVERSAL").copied().unwrap_or(0)).max(0);
    let wastage_cost = map.get("WASTAGE").copied().unwrap_or(0);
    let count_variance = map.get("STOCK_COUNT_ADJ").copied().unwrap_or(0);
    let food_cost_pct = if net_sales_minor > 0 {
        (theoretical_cogs as f64 * 100.0 / net_sales_minor as f64 * 10.0).round() / 10.0
    } else {
        0.0
    };

    Ok(Json(json!({
        "from_date": from_s,
        "to_date": to_s,
        "net_sales_minor": net_sales_minor,
        "purchases_minor": purchases,
        "theoretical_cogs_minor": theoretical_cogs,
        "wastage_cost_minor": wastage_cost,
        "stock_count_variance_minor": count_variance,
        "gross_profit_minor": net_sales_minor - theoretical_cogs - wastage_cost,
        "food_cost_pct": food_cost_pct,
    })))
}

pub async fn get_stock_valuation(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(String, i64, i64, i64)> = sqlx::query_as(
        r#"
        SELECT category,
               COUNT(*)::bigint,
               COUNT(*) FILTER (WHERE current_stock_thousandths <= reorder_level_thousandths)::bigint,
               COALESCE(SUM(CASE WHEN current_stock_thousandths > 0 THEN (current_stock_thousandths::numeric * avg_unit_cost_milli_paise::numeric / 1000000) ELSE 0 END), 0)::bigint
        FROM raw_materials
        WHERE outlet_id = $1 AND is_active = TRUE
        GROUP BY category
        ORDER BY category ASC
        "#,
    )
    .bind(outlet_id).fetch_all(&mut *tx).await?;
    tx.commit().await?;

    let total_val: i64 = rows.iter().map(|r| r.3).sum();
    let low_count: i64 = rows.iter().map(|r| r.2).sum();
    Ok(Json(json!({
        "total_valuation_minor": total_val,
        "low_stock_count": low_count,
        "by_category": rows.into_iter().map(|r| json!({
            "category": r.0, "material_count": r.1, "low_stock_count": r.2, "valuation_minor": r.3
        })).collect::<Vec<_>>(),
    })))
}

// =====================================================================
// Sync Bundle Loader (Cloud -> Master Station SQLite Mirror)
// =====================================================================

pub(crate) async fn load_inventory_bundle(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
) -> AppResult<Value> {
    let materials: Vec<(Uuid, String, String, String, i64, i64, i64, i64)> = sqlx::query_as(
        "SELECT id, name, category, base_unit_code, current_stock_thousandths, reorder_level_thousandths, avg_unit_cost_milli_paise, version FROM raw_materials WHERE outlet_id = $1 AND is_active = TRUE",
    )
    .bind(outlet_id).fetch_all(&mut **tx).await?;

    let recipes: Vec<(Uuid, Option<Uuid>, Option<Uuid>, Option<Uuid>, i64, i64)> = sqlx::query_as(
        "SELECT id, menu_item_id, menu_item_variation_id, addon_item_id, yield_quantity_thousandths, version FROM recipes WHERE outlet_id = $1 AND is_active = TRUE",
    )
    .bind(outlet_id).fetch_all(&mut **tx).await?;

    let ingredients: Vec<(Uuid, Uuid, i64, i32)> = sqlx::query_as(
        "SELECT recipe_id, raw_material_id, quantity_thousandths, wastage_pct_bps FROM recipe_ingredients WHERE outlet_id = $1",
    )
    .bind(outlet_id).fetch_all(&mut **tx).await?;

    Ok(json!({
        "raw_materials": materials.into_iter().map(|m| json!({
            "id": m.0, "name": m.1, "category": m.2, "base_unit_code": m.3,
            "current_stock_thousandths": m.4, "reorder_level_thousandths": m.5,
            "avg_unit_cost_milli_paise": m.6, "version": m.7,
        })).collect::<Vec<_>>(),
        "recipes": recipes.into_iter().map(|r| json!({
            "id": r.0, "menu_item_id": r.1, "menu_item_variation_id": r.2,
            "addon_item_id": r.3, "yield_quantity_thousandths": r.4, "version": r.5,
        })).collect::<Vec<_>>(),
        "recipe_ingredients": ingredients.into_iter().map(|i| json!({
            "recipe_id": i.0, "raw_material_id": i.1,
            "quantity_thousandths": i.2, "wastage_pct_bps": i.3,
        })).collect::<Vec<_>>(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_weighted_average_cost_and_wastage_adjusted_qty() {
        // Opening 2 kg @ ₹100/kg -> 100_000 mp/unit (if base = kg, 10000 paise = 10_000_000 mp? wait: 10000 * 1000 = 10_000_000)
        // Add 2 kg for ₹300 (30_000 paise) -> avg should be ₹125/kg = 12_500_000 mp
        let avg1 = compute_weighted_avg_cost_milli_paise(0, 0, 2000, 20_000);
        assert_eq!(avg1, 10_000_000);
        let avg2 = compute_weighted_avg_cost_milli_paise(2000, avg1, 2000, 30_000);
        assert_eq!(avg2, 12_500_000);
        assert_eq!(cost_minor_from_milli_paise(1000, avg2), 12_500);

        // 1000th net with 20% trim loss -> 1250th gross
        assert_eq!(effective_ingredient_qty_th(1000, 2000), 1250);
    }
}
