use axum::extract::{Path, Query, State};
use axum::Json;
use chrono::{DateTime, NaiveDate, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{Postgres, Transaction};
use std::collections::{BTreeMap, HashMap, HashSet};
use uuid::Uuid;

use crate::auth::TenantUser;
use crate::db::begin_tenant_tx;
use crate::domain::new_id;
use crate::error::{AppError, AppResult};
use crate::routes::reports::parse_ist_date_range;
use crate::services::inventory_engine::{
    compute_avt, compute_wac_mp, convert_to_base_th, cost_minor_from_mp, expand_recipe_dag,
    would_create_recipe_cycle, DagRecipe, DagRecipeLine,
};
use crate::state::AppState;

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

pub(crate) async fn resolve_unit_factor_tx(
    tx: &mut Transaction<'_, Postgres>,
    item_id: Uuid,
    unit_code: &str,
) -> AppResult<(String, i64)> {
    let clean = unit_code.trim().to_ascii_lowercase();
    let base_unit: Option<String> = sqlx::query_scalar(
        "SELECT base_unit_code FROM inventory_items WHERE id = $1",
    )
    .bind(item_id)
    .fetch_optional(&mut **tx)
    .await?;
    let Some(base) = base_unit else {
        return Err(AppError::not_found("ITEM_NOT_FOUND", "Inventory item not found."));
    };
    if clean.is_empty() || clean == base.to_ascii_lowercase() {
        return Ok((base, 1000));
    }
    let factor: Option<i64> = sqlx::query_scalar(
        "SELECT factor_to_base_th FROM inventory_item_units WHERE inventory_item_id = $1 AND lower(unit_code) = $2",
    )
    .bind(item_id)
    .bind(&clean)
    .fetch_optional(&mut **tx)
    .await?;
    let Some(f) = factor else {
        return Err(AppError::bad_request(
            "UNKNOWN_UNIT",
            format!("Unit '{clean}' is not configured for this inventory item (base unit: '{base}')."),
        ));
    };
    Ok((clean, f.max(1)))
}

#[derive(Debug, Deserialize)]
pub struct InventoryQuery {
    pub item_class: Option<String>,
    pub low_stock_only: Option<bool>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub limit: Option<i64>,
}

// =====================================================================
// Settings (Decoupled Mode Toggle)
// =====================================================================

#[derive(Debug, Deserialize)]
pub struct UpdateInventorySettingsReq {
    pub inventory_mode: Option<String>,
    pub inventory_deduction_mode: Option<String>,
    pub auto_86_on_zero_stock: Option<bool>,
    pub price_alert_threshold_bps: Option<i32>,
}

pub async fn get_inventory_settings(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let row: (String, String, bool, i32) = sqlx::query_as(
        "SELECT inventory_mode, inventory_deduction_mode, auto_86_on_zero_stock, price_alert_threshold_bps FROM outlet_settings WHERE outlet_id = $1",
    )
    .bind(outlet_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({
        "inventory_mode": row.0,
        "inventory_deduction_mode": row.1,
        "auto_86_on_zero_stock": row.2,
        "price_alert_threshold_bps": row.3,
    })))
}

pub async fn update_inventory_settings(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<UpdateInventorySettingsReq>,
) -> AppResult<Json<Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can change inventory settings."));
    }
    let mode = req.inventory_mode.as_deref().map(|s| s.trim().to_ascii_uppercase());
    if let Some(m) = mode.as_deref() && !matches!(m, "DISABLED" | "TRACKED") {
        return Err(AppError::bad_request("INVALID_MODE", "inventory_mode must be DISABLED or TRACKED."));
    }
    let dmode = req.inventory_deduction_mode.as_deref().map(|s| s.trim().to_ascii_uppercase());
    if let Some(d) = dmode.as_deref() && !matches!(d, "ON_SALE_ASYNC" | "EOD_THEORETICAL" | "MANUAL_AUDIT_ONLY") {
        return Err(AppError::bad_request("INVALID_DEDUCTION_MODE", "Invalid deduction mode."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let row: (String, String, bool, i32) = sqlx::query_as(
        r#"
        UPDATE outlet_settings SET
          inventory_mode            = COALESCE($2, inventory_mode),
          inventory_deduction_mode  = COALESCE($3, inventory_deduction_mode),
          auto_86_on_zero_stock     = COALESCE($4, auto_86_on_zero_stock),
          price_alert_threshold_bps = COALESCE($5, price_alert_threshold_bps),
          version                   = version + 1
        WHERE outlet_id = $1
        RETURNING inventory_mode, inventory_deduction_mode, auto_86_on_zero_stock, price_alert_threshold_bps
        "#,
    )
    .bind(outlet_id)
    .bind(mode)
    .bind(dmode)
    .bind(req.auto_86_on_zero_stock)
    .bind(req.price_alert_threshold_bps.map(|v| v.clamp(0, 10_000)))
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("UPDATE outlet_sync_cursors SET settings_version = settings_version + 1 WHERE outlet_id = $1")
        .bind(outlet_id)
        .execute(&mut *tx)
        .await?;
    bump_inventory_cursor(&mut tx, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "SETTINGS_UPDATED");
    Ok(Json(json!({
        "inventory_mode": row.0,
        "inventory_deduction_mode": row.1,
        "auto_86_on_zero_stock": row.2,
        "price_alert_threshold_bps": row.3,
    })))
}

// =====================================================================
// Unified Inventory Items & Multi-Unit Conversions
// =====================================================================

#[derive(Debug, Deserialize)]
pub struct UnitInput {
    pub unit_code: String,
    pub factor_to_base_th: i64,
    #[serde(default)]
    pub is_purchase_default: bool,
    #[serde(default)]
    pub is_recipe_default: bool,
}

#[derive(Debug, Deserialize)]
pub struct UpsertInventoryItemReq {
    pub id: Option<Uuid>,
    pub sku: Option<String>,
    pub name: String,
    pub category: Option<String>,
    pub item_class: Option<String>,
    pub base_unit_code: String,
    #[serde(default)]
    pub track_expiry: bool,
    pub min_shelf_life_days: Option<i32>,
    pub preferred_supplier_id: Option<Uuid>,
    pub par_level_th: Option<i64>,
    pub reorder_level_th: Option<i64>,
    pub avg_unit_cost_mp: Option<i64>,
    pub opening_stock_th: Option<i64>,
    #[serde(default)]
    pub units: Vec<UnitInput>,
}

pub async fn list_inventory_items(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<InventoryQuery>,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let class_filter = q.item_class.as_deref().map(|s| s.trim().to_ascii_uppercase()).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, Option<String>, String, String, String, String, bool, i32, Option<Uuid>, i64, i64, i64, i64, i64, i64, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT id, sku, name, category, item_class, base_unit_code, track_expiry, min_shelf_life_days,
               preferred_supplier_id, current_stock_th, par_level_th, reorder_level_th,
               avg_unit_cost_mp, last_purchase_cost_mp, version, updated_at
        FROM inventory_items
        WHERE outlet_id = $1 AND is_active = TRUE
          AND ($2::text IS NULL OR item_class = $2)
          AND ($3 = FALSE OR current_stock_th <= reorder_level_th)
        ORDER BY item_class ASC, category ASC, name ASC
        "#,
    )
    .bind(outlet_id)
    .bind(class_filter)
    .bind(q.low_stock_only.unwrap_or(false))
    .fetch_all(&mut *tx)
    .await?;

    let units_rows: Vec<(Uuid, String, i64, bool, bool)> = sqlx::query_as(
        "SELECT inventory_item_id, unit_code, factor_to_base_th, is_purchase_default, is_recipe_default FROM inventory_item_units WHERE outlet_id = $1 ORDER BY factor_to_base_th ASC",
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    let mut units_map: HashMap<Uuid, Vec<Value>> = HashMap::new();
    for (iid, code, factor, is_p, is_r) in units_rows {
        units_map.entry(iid).or_default().push(json!({
            "unit_code": code,
            "factor_to_base_th": factor,
            "is_purchase_default": is_p,
            "is_recipe_default": is_r,
        }));
    }

    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0, "sku": r.1, "name": r.2, "category": r.3, "item_class": r.4,
        "base_unit_code": r.5, "track_expiry": r.6, "min_shelf_life_days": r.7,
        "preferred_supplier_id": r.8, "current_stock_th": r.9, "par_level_th": r.10,
        "reorder_level_th": r.11, "avg_unit_cost_mp": r.12, "last_purchase_cost_mp": r.13,
        "version": r.14, "updated_at": r.15,
        "units": units_map.remove(&r.0).unwrap_or_default(),
    })).collect()))
}

pub async fn upsert_inventory_item(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<UpsertInventoryItemReq>,
) -> AppResult<Json<Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can manage inventory items."));
    }
    let name = req.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("INVALID_NAME", "Item name is required."));
    }
    let base_unit = req.base_unit_code.trim().to_ascii_lowercase();
    if base_unit.is_empty() {
        return Err(AppError::bad_request("INVALID_UNIT", "Base unit is required."));
    }
    let item_class = req.item_class.as_deref().unwrap_or("RAW").trim().to_ascii_uppercase();
    if !matches!(item_class.as_str(), "RAW" | "SEMI_FINISHED" | "PACKAGED" | "CONSUMABLE") {
        return Err(AppError::bad_request("INVALID_CLASS", "item_class must be RAW, SEMI_FINISHED, PACKAGED, or CONSUMABLE."));
    }
    let is_new = req.id.is_none();
    let id = req.id.unwrap_or_else(new_id);
    let opening = req.opening_stock_th.unwrap_or(0);
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let ver = bump_inventory_cursor(&mut tx, outlet_id).await?;

    sqlx::query(
        r#"
        INSERT INTO inventory_items (
          id, tenant_id, outlet_id, sku, name, category, item_class, base_unit_code,
          track_expiry, min_shelf_life_days, preferred_supplier_id, current_stock_th,
          par_level_th, reorder_level_th, avg_unit_cost_mp, version
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
        ON CONFLICT (id) DO UPDATE SET
          sku                   = EXCLUDED.sku,
          name                  = EXCLUDED.name,
          category              = EXCLUDED.category,
          item_class            = EXCLUDED.item_class,
          base_unit_code        = EXCLUDED.base_unit_code,
          track_expiry          = EXCLUDED.track_expiry,
          min_shelf_life_days   = EXCLUDED.min_shelf_life_days,
          preferred_supplier_id = EXCLUDED.preferred_supplier_id,
          par_level_th          = EXCLUDED.par_level_th,
          reorder_level_th      = EXCLUDED.reorder_level_th,
          avg_unit_cost_mp      = COALESCE($17, inventory_items.avg_unit_cost_mp),
          version               = EXCLUDED.version
        WHERE inventory_items.tenant_id = EXCLUDED.tenant_id
          AND inventory_items.outlet_id = EXCLUDED.outlet_id
        "#,
    )
    .bind(id)
    .bind(user.tenant_id)
    .bind(outlet_id)
    .bind(req.sku.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(name)
    .bind(req.category.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("General"))
    .bind(&item_class)
    .bind(&base_unit)
    .bind(req.track_expiry)
    .bind(req.min_shelf_life_days.unwrap_or(0).max(0))
    .bind(req.preferred_supplier_id)
    .bind(if is_new { opening } else { 0 })
    .bind(req.par_level_th.unwrap_or(0).max(0))
    .bind(req.reorder_level_th.unwrap_or(0).max(0))
    .bind(req.avg_unit_cost_mp.unwrap_or(0).max(0))
    .bind(ver)
    .bind(req.avg_unit_cost_mp.map(|v| v.max(0)))
    .execute(&mut *tx)
    .await?;

    sqlx::query("DELETE FROM inventory_item_units WHERE inventory_item_id = $1 AND outlet_id = $2")
        .bind(id)
        .bind(outlet_id)
        .execute(&mut *tx)
        .await?;
    for u in &req.units {
        let code = u.unit_code.trim().to_ascii_lowercase();
        if code.is_empty() || code == base_unit || u.factor_to_base_th <= 0 {
            continue;
        }
        sqlx::query(
            r#"
            INSERT INTO inventory_item_units (tenant_id, outlet_id, inventory_item_id, unit_code, factor_to_base_th, is_purchase_default, is_recipe_default)
            VALUES ($1,$2,$3,$4,$5,$6,$7)
            ON CONFLICT (inventory_item_id, unit_code) DO UPDATE SET
              factor_to_base_th   = EXCLUDED.factor_to_base_th,
              is_purchase_default = EXCLUDED.is_purchase_default,
              is_recipe_default   = EXCLUDED.is_recipe_default
            "#,
        )
        .bind(user.tenant_id)
        .bind(outlet_id)
        .bind(id)
        .bind(&code)
        .bind(u.factor_to_base_th)
        .bind(u.is_purchase_default)
        .bind(u.is_recipe_default)
        .execute(&mut *tx)
        .await?;
    }

    if is_new && opening != 0 {
        let cost = cost_minor_from_mp(opening.abs(), req.avg_unit_cost_mp.unwrap_or(0));
        sqlx::query(
            r#"
            INSERT INTO stock_ledger (
              tenant_id, outlet_id, idempotency_key, inventory_item_id, movement_type,
              unit_code, input_qty_th, base_delta_th, unit_cost_mp, total_cost_minor,
              reference_type, notes, actor_name
            ) VALUES ($1,$2,$3,$4,'OPENING',$5,$6,$6,$7,$8,'OPENING','Opening balance',$9)
            "#,
        )
        .bind(user.tenant_id)
        .bind(outlet_id)
        .bind(format!("opening:{id}"))
        .bind(id)
        .bind(&base_unit)
        .bind(opening)
        .bind(req.avg_unit_cost_mp.unwrap_or(0))
        .bind(cost)
        .bind(user.role.as_str())
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;
    state.notify_outlet(outlet_id, "INVENTORY_UPDATED");
    Ok(Json(json!({ "id": id, "name": name, "item_class": item_class, "base_unit_code": base_unit })))
}

#[derive(Debug, Deserialize)]
pub struct AdjustStockReq {
    pub unit_code: Option<String>,
    pub quantity_delta_th: i64,
    pub notes: Option<String>,
}

pub async fn adjust_inventory_item_stock(
    State(state): State<AppState>,
    user: TenantUser,
    Path((outlet_id, item_id)): Path<(Uuid, Uuid)>,
    Json(req): Json<AdjustStockReq>,
) -> AppResult<Json<Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can adjust stock."));
    }
    if req.quantity_delta_th == 0 {
        return Err(AppError::bad_request("ZERO_DELTA", "Adjustment delta cannot be zero."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let (uc, factor) = resolve_unit_factor_tx(&mut tx, item_id, req.unit_code.as_deref().unwrap_or("")).await?;
    let base_delta = convert_to_base_th(req.quantity_delta_th.abs(), factor) * req.quantity_delta_th.signum();

    let row: Option<(i64, i64)> = sqlx::query_as(
        "UPDATE inventory_items SET current_stock_th = current_stock_th + $2, version = version + 1 WHERE id = $1 AND outlet_id = $3 RETURNING current_stock_th, avg_unit_cost_mp",
    )
    .bind(item_id)
    .bind(base_delta)
    .bind(outlet_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((new_stock, avg_mp)) = row else {
        return Err(AppError::not_found("ITEM_NOT_FOUND", "Inventory item not found."));
    };
    let cost = cost_minor_from_mp(base_delta.abs(), avg_mp);
    sqlx::query(
        r#"
        INSERT INTO stock_ledger (
          tenant_id, outlet_id, idempotency_key, inventory_item_id, movement_type,
          unit_code, input_qty_th, base_delta_th, unit_cost_mp, total_cost_minor,
          reference_type, notes, actor_name
        ) VALUES ($1,$2,$3,$4,'MANUAL_ADJ',$5,$6,$7,$8,$9,'MANUAL',$10,$11)
        "#,
    )
    .bind(user.tenant_id)
    .bind(outlet_id)
    .bind(new_id().to_string())
    .bind(item_id)
    .bind(&uc)
    .bind(req.quantity_delta_th)
    .bind(base_delta)
    .bind(avg_mp)
    .bind(cost)
    .bind(req.notes.as_deref().unwrap_or("Manual adjustment"))
    .bind(user.role.as_str())
    .execute(&mut *tx)
    .await?;
    bump_inventory_cursor(&mut tx, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "INVENTORY_UPDATED");
    Ok(Json(json!({ "id": item_id, "current_stock_th": new_stock })))
}

// =====================================================================
// DAG Sub-Recipes & Cost Rollup
// =====================================================================

#[derive(Debug, Deserialize)]
pub struct RecipeLineInput {
    pub inventory_item_id: Uuid,
    pub unit_code: String,
    pub input_qty_th: i64,
    pub yield_loss_bps: Option<i32>,
}

#[derive(Debug, Deserialize)]
pub struct UpsertRecipeReq {
    pub target_type: String,
    pub target_id: Uuid,
    pub yield_qty_th: Option<i64>,
    pub yield_unit_code: Option<String>,
    pub instructions: Option<String>,
    pub lines: Vec<RecipeLineInput>,
}

async fn load_subrecipe_dag_tx(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
) -> AppResult<HashMap<Uuid, DagRecipe>> {
    let recs: Vec<(Uuid, Uuid, i64)> = sqlx::query_as(
        "SELECT id, target_id, yield_qty_th FROM recipes WHERE outlet_id = $1 AND target_type = 'INVENTORY_ITEM' AND is_active = TRUE",
    )
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;
    let lines: Vec<(Uuid, Uuid, i64, i32)> = sqlx::query_as(
        "SELECT recipe_id, inventory_item_id, base_qty_th, yield_loss_bps FROM recipe_lines WHERE outlet_id = $1",
    )
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;
    let mut by_rec: HashMap<Uuid, Vec<DagRecipeLine>> = HashMap::new();
    for (rid, iid, bq, yl) in lines {
        by_rec.entry(rid).or_default().push(DagRecipeLine {
            inventory_item_id: iid,
            base_qty_th: bq,
            yield_loss_bps: yl,
        });
    }
    Ok(recs
        .into_iter()
        .map(|(rid, target_id, yq)| {
            (
                target_id,
                DagRecipe {
                    yield_qty_th: yq.max(1),
                    lines: by_rec.remove(&rid).unwrap_or_default(),
                },
            )
        })
        .collect())
}

pub async fn list_recipes(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let recs: Vec<(Uuid, String, Uuid, i64, String, String, i64)> = sqlx::query_as(
        "SELECT id, target_type, target_id, yield_qty_th, yield_unit_code, instructions, version FROM recipes WHERE outlet_id = $1 AND is_active = TRUE ORDER BY created_at DESC",
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    let lines: Vec<(Uuid, Uuid, String, String, i64, i64, i32, i64)> = sqlx::query_as(
        r#"
        SELECT rl.recipe_id, rl.inventory_item_id, ii.name, rl.unit_code, rl.input_qty_th, rl.base_qty_th, rl.yield_loss_bps, ii.avg_unit_cost_mp
        FROM recipe_lines rl
        JOIN inventory_items ii ON ii.id = rl.inventory_item_id
        WHERE rl.outlet_id = $1
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    let subrecipes = load_subrecipe_dag_tx(&mut tx, outlet_id).await?;
    let item_costs: HashMap<Uuid, i64> = sqlx::query_as::<_, (Uuid, i64)>(
        "SELECT id, avg_unit_cost_mp FROM inventory_items WHERE outlet_id = $1",
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?
    .into_iter()
    .collect();
    tx.commit().await?;

    let mut line_map: HashMap<Uuid, Vec<Value>> = HashMap::new();
    let mut dag_lines_map: HashMap<Uuid, Vec<DagRecipeLine>> = HashMap::new();
    for (rid, iid, name, uc, iq, bq, yl, mp) in lines {
        line_map.entry(rid).or_default().push(json!({
            "inventory_item_id": iid,
            "item_name": name,
            "unit_code": uc,
            "input_qty_th": iq,
            "base_qty_th": bq,
            "yield_loss_bps": yl,
            "line_cost_minor": cost_minor_from_mp(bq, mp),
        }));
        dag_lines_map.entry(rid).or_default().push(DagRecipeLine {
            inventory_item_id: iid,
            base_qty_th: bq,
            yield_loss_bps: yl,
        });
    }

    Ok(Json(recs.into_iter().map(|(rid, ttype, tid, yq, yuc, instr, ver)| {
        let dl = dag_lines_map.remove(&rid).unwrap_or_default();
        let expanded = expand_recipe_dag(&DagRecipe { yield_qty_th: yq, lines: dl }, yq, &subrecipes);
        let rolled_cost_minor: i64 = expanded
            .iter()
            .map(|(iid, qty)| cost_minor_from_mp(*qty, *item_costs.get(iid).unwrap_or(&0)))
            .sum();
        json!({
            "id": rid,
            "target_type": ttype,
            "target_id": tid,
            "yield_qty_th": yq,
            "yield_unit_code": yuc,
            "instructions": instr,
            "rolled_cost_minor": rolled_cost_minor,
            "version": ver,
            "lines": line_map.remove(&rid).unwrap_or_default(),
        })
    }).collect()))
}

pub async fn upsert_recipe(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<UpsertRecipeReq>,
) -> AppResult<Json<Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can manage recipes."));
    }
    let ttype = req.target_type.trim().to_ascii_uppercase();
    if !matches!(ttype.as_str(), "MENU_ITEM" | "VARIATION" | "ADDON" | "INVENTORY_ITEM") {
        return Err(AppError::bad_request("INVALID_TARGET", "Invalid recipe target_type."));
    }
    if req.lines.is_empty() {
        return Err(AppError::bad_request("EMPTY_RECIPE", "Add at least one ingredient line."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    if ttype == "INVENTORY_ITEM" {
        let subrecipes = load_subrecipe_dag_tx(&mut tx, outlet_id).await?;
        let graph: HashMap<Uuid, Vec<Uuid>> = subrecipes
            .into_iter()
            .map(|(k, v)| (k, v.lines.into_iter().map(|l| l.inventory_item_id).collect()))
            .collect();
        let deps: Vec<Uuid> = req.lines.iter().map(|l| l.inventory_item_id).collect();
        if would_create_recipe_cycle(req.target_id, &deps, &graph) {
            return Err(AppError::bad_request(
                "RECIPE_CYCLE",
                "Sub-recipe creates a circular dependency or exceeds max nesting depth (5).",
            ));
        }
    }

    let ver = bump_inventory_cursor(&mut tx, outlet_id).await?;
    let yq = req.yield_qty_th.unwrap_or(1000).max(1);
    let yuc = req.yield_unit_code.as_deref().unwrap_or("pcs").trim().to_ascii_lowercase();
    let rid: Uuid = sqlx::query_scalar(
        r#"
        INSERT INTO recipes (id, tenant_id, outlet_id, target_type, target_id, yield_qty_th, yield_unit_code, instructions, is_active, version)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE,$9)
        ON CONFLICT (outlet_id, target_type, target_id) WHERE is_active = TRUE DO UPDATE SET
          yield_qty_th    = EXCLUDED.yield_qty_th,
          yield_unit_code = EXCLUDED.yield_unit_code,
          instructions    = EXCLUDED.instructions,
          version         = EXCLUDED.version
        RETURNING id
        "#,
    )
    .bind(new_id())
    .bind(user.tenant_id)
    .bind(outlet_id)
    .bind(&ttype)
    .bind(req.target_id)
    .bind(yq)
    .bind(&yuc)
    .bind(req.instructions.as_deref().unwrap_or(""))
    .bind(ver)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query("DELETE FROM recipe_lines WHERE recipe_id = $1")
        .bind(rid)
        .execute(&mut *tx)
        .await?;
    for ln in &req.lines {
        if ln.input_qty_th <= 0 {
            continue;
        }
        let (uc, factor) = resolve_unit_factor_tx(&mut tx, ln.inventory_item_id, &ln.unit_code).await?;
        let base_qty = convert_to_base_th(ln.input_qty_th, factor).max(1);
        sqlx::query(
            r#"
            INSERT INTO recipe_lines (recipe_id, inventory_item_id, tenant_id, outlet_id, unit_code, input_qty_th, base_qty_th, yield_loss_bps)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
            ON CONFLICT (recipe_id, inventory_item_id) DO UPDATE SET
              unit_code      = EXCLUDED.unit_code,
              input_qty_th   = EXCLUDED.input_qty_th,
              base_qty_th    = EXCLUDED.base_qty_th,
              yield_loss_bps = EXCLUDED.yield_loss_bps
            "#,
        )
        .bind(rid)
        .bind(ln.inventory_item_id)
        .bind(user.tenant_id)
        .bind(outlet_id)
        .bind(&uc)
        .bind(ln.input_qty_th)
        .bind(base_qty)
        .bind(ln.yield_loss_bps.unwrap_or(0).clamp(0, 9000))
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;
    state.notify_outlet(outlet_id, "INVENTORY_UPDATED");
    Ok(Json(json!({ "id": rid, "target_type": ttype, "target_id": req.target_id })))
}

// =====================================================================
// Production / Prep Batches (SEMI_FINISHED Items)
// =====================================================================

#[derive(Debug, Deserialize)]
pub struct CreateProductionBatchReq {
    pub inventory_item_id: Uuid,
    pub output_qty_th: i64,
    pub output_unit_code: Option<String>,
    pub notes: Option<String>,
}

pub async fn list_production_batches(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, String, Uuid, String, i64, String, i64, i64, String, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT pb.id, pb.batch_number, pb.inventory_item_id, ii.name, pb.output_qty_th, pb.output_unit_code,
               pb.total_cost_minor, pb.unit_cost_mp, pb.notes, pb.produced_by, pb.created_at
        FROM production_batches pb
        JOIN inventory_items ii ON ii.id = pb.inventory_item_id
        WHERE pb.outlet_id = $1
        ORDER BY pb.created_at DESC
        LIMIT 100
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0, "batch_number": r.1, "inventory_item_id": r.2, "item_name": r.3,
        "output_qty_th": r.4, "output_unit_code": r.5, "total_cost_minor": r.6,
        "unit_cost_mp": r.7, "notes": r.8, "produced_by": r.9, "created_at": r.10,
    })).collect()))
}

pub async fn create_production_batch(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<CreateProductionBatchReq>,
) -> AppResult<Json<Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can log production batches."));
    }
    if req.output_qty_th <= 0 {
        return Err(AppError::bad_request("INVALID_QTY", "Output quantity must be positive."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let (out_uc, out_factor) = resolve_unit_factor_tx(&mut tx, req.inventory_item_id, req.output_unit_code.as_deref().unwrap_or("")).await?;
    let out_base_th = convert_to_base_th(req.output_qty_th, out_factor).max(1);

    let subrecipes = load_subrecipe_dag_tx(&mut tx, outlet_id).await?;
    let Some(rec) = subrecipes.get(&req.inventory_item_id).cloned() else {
        return Err(AppError::bad_request("NO_RECIPE", "Define a recipe for this prep item before running a production batch."));
    };
    let consumed = expand_recipe_dag(&rec, out_base_th, &HashMap::new()); // direct children only (semi-finished holds its own stock)
    let batch_id = new_id();
    let seq: i64 = sqlx::query_scalar("SELECT COUNT(*)::bigint + 1 FROM production_batches WHERE outlet_id = $1")
        .bind(outlet_id).fetch_one(&mut *tx).await?;
    let batch_no = format!("PRD-{seq:05}");

    let mut total_cost = 0i64;
    let mut inputs = Vec::new();
    for (ing_id, req_th) in consumed {
        let (ing_unit, ing_mp): (String, i64) = sqlx::query_as(
            "UPDATE inventory_items SET current_stock_th = current_stock_th - $2, version = version + 1 WHERE id = $1 AND outlet_id = $3 RETURNING base_unit_code, avg_unit_cost_mp",
        )
        .bind(ing_id)
        .bind(req_th)
        .bind(outlet_id)
        .fetch_one(&mut *tx)
        .await?;
        let c = cost_minor_from_mp(req_th, ing_mp);
        total_cost += c;
        inputs.push((ing_id, req_th, c));
        sqlx::query(
            r#"
            INSERT INTO stock_ledger (
              tenant_id, outlet_id, idempotency_key, inventory_item_id, movement_type,
              unit_code, input_qty_th, base_delta_th, unit_cost_mp, total_cost_minor,
              reference_type, reference_id, notes, actor_name
            ) VALUES ($1,$2,$3,$4,'PRODUCTION_CONSUME',$5,$6,$7,$8,$9,'PRODUCTION',$10,$11,$12)
            "#,
        )
        .bind(user.tenant_id).bind(outlet_id).bind(format!("prd_in:{batch_id}:{ing_id}"))
        .bind(ing_id).bind(&ing_unit).bind(-req_th).bind(-req_th).bind(ing_mp).bind(c)
        .bind(batch_id).bind(&batch_no).bind(user.role.as_str())
        .execute(&mut *tx).await?;
    }

    let (cur_stock, cur_mp): (i64, i64) = sqlx::query_as(
        "SELECT current_stock_th, avg_unit_cost_mp FROM inventory_items WHERE id = $1 AND outlet_id = $2",
    )
    .bind(req.inventory_item_id).bind(outlet_id).fetch_one(&mut *tx).await?;
    let next_mp = compute_wac_mp(cur_stock, cur_mp, out_base_th, total_cost);

    sqlx::query(
        "INSERT INTO production_batches (id, tenant_id, outlet_id, batch_number, inventory_item_id, output_qty_th, output_unit_code, output_base_th, total_cost_minor, unit_cost_mp, notes, produced_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
    )
    .bind(batch_id).bind(user.tenant_id).bind(outlet_id).bind(&batch_no).bind(req.inventory_item_id)
    .bind(req.output_qty_th).bind(&out_uc).bind(out_base_th).bind(total_cost).bind(next_mp)
    .bind(req.notes.as_deref().unwrap_or("")).bind(user.role.as_str())
    .execute(&mut *tx).await?;

    for (ing_id, req_th, c) in inputs {
        sqlx::query(
            "INSERT INTO production_batch_inputs (tenant_id, outlet_id, production_batch_id, inventory_item_id, base_qty_th, cost_minor) VALUES ($1,$2,$3,$4,$5,$6)",
        )
        .bind(user.tenant_id).bind(outlet_id).bind(batch_id).bind(ing_id).bind(req_th).bind(c)
        .execute(&mut *tx).await?;
    }

    sqlx::query("UPDATE inventory_items SET current_stock_th = current_stock_th + $2, avg_unit_cost_mp = $3, version = version + 1 WHERE id = $1")
        .bind(req.inventory_item_id).bind(out_base_th).bind(next_mp).execute(&mut *tx).await?;
    sqlx::query(
        r#"
        INSERT INTO stock_ledger (
          tenant_id, outlet_id, idempotency_key, inventory_item_id, movement_type,
          unit_code, input_qty_th, base_delta_th, unit_cost_mp, total_cost_minor,
          reference_type, reference_id, notes, actor_name
        ) VALUES ($1,$2,$3,$4,'PRODUCTION_OUTPUT',$5,$6,$7,$8,$9,'PRODUCTION',$10,$11,$12)
        "#,
    )
    .bind(user.tenant_id).bind(outlet_id).bind(format!("prd_out:{batch_id}"))
    .bind(req.inventory_item_id).bind(&out_uc).bind(req.output_qty_th).bind(out_base_th).bind(next_mp).bind(total_cost)
    .bind(batch_id).bind(&batch_no).bind(user.role.as_str())
    .execute(&mut *tx).await?;

    bump_inventory_cursor(&mut tx, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "INVENTORY_UPDATED");
    Ok(Json(json!({ "id": batch_id, "batch_number": batch_no, "total_cost_minor": total_cost, "unit_cost_mp": next_mp })))
}

// =====================================================================
// Wastage, Stock Ledger, Physical Stock Counts & AvT Variance
// =====================================================================

#[derive(Debug, Deserialize)]
pub struct CreateWastageReq {
    pub inventory_item_id: Option<Uuid>,
    pub menu_item_id: Option<Uuid>,
    pub unit_code: Option<String>,
    pub input_qty_th: i64,
    pub reason: String,
    pub notes: Option<String>,
}

pub async fn list_wastage(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, Option<Uuid>, Option<String>, String, i64, i64, String, i64, String, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT w.id, w.inventory_item_id, ii.name, w.unit_code, w.input_qty_th, w.base_qty_th,
               w.reason, w.cost_minor, w.notes, w.actor_name, w.created_at
        FROM wastage_logs w
        LEFT JOIN inventory_items ii ON ii.id = w.inventory_item_id
        WHERE w.outlet_id = $1
        ORDER BY w.created_at DESC
        LIMIT 200
        "#,
    )
    .bind(outlet_id).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0, "inventory_item_id": r.1, "item_name": r.2, "unit_code": r.3,
        "input_qty_th": r.4, "base_qty_th": r.5, "reason": r.6, "cost_minor": r.7,
        "notes": r.8, "actor_name": r.9, "created_at": r.10,
    })).collect()))
}

pub async fn create_wastage(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<CreateWastageReq>,
) -> AppResult<Json<Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can record wastage."));
    }
    if req.input_qty_th <= 0 || req.inventory_item_id.is_none() {
        return Err(AppError::bad_request("INVALID_WASTAGE", "Select an item and positive quantity."));
    }
    let item_id = req.inventory_item_id.unwrap();
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let (uc, factor) = resolve_unit_factor_tx(&mut tx, item_id, req.unit_code.as_deref().unwrap_or("")).await?;
    let base_qty = convert_to_base_th(req.input_qty_th, factor).max(1);
    let avg_mp: i64 = sqlx::query_scalar(
        "UPDATE inventory_items SET current_stock_th = current_stock_th - $2, version = version + 1 WHERE id = $1 AND outlet_id = $3 RETURNING avg_unit_cost_mp",
    )
    .bind(item_id).bind(base_qty).bind(outlet_id).fetch_one(&mut *tx).await?;
    let cost = cost_minor_from_mp(base_qty, avg_mp);
    let wid = new_id();
    let reason = req.reason.trim().to_ascii_uppercase();
    sqlx::query(
        "INSERT INTO wastage_logs (id, tenant_id, outlet_id, inventory_item_id, menu_item_id, unit_code, input_qty_th, base_qty_th, reason, cost_minor, notes, actor_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
    )
    .bind(wid).bind(user.tenant_id).bind(outlet_id).bind(item_id).bind(req.menu_item_id)
    .bind(&uc).bind(req.input_qty_th).bind(base_qty).bind(&reason).bind(cost)
    .bind(req.notes.as_deref().unwrap_or("")).bind(user.role.as_str())
    .execute(&mut *tx).await?;
    sqlx::query(
        r#"
        INSERT INTO stock_ledger (
          tenant_id, outlet_id, idempotency_key, inventory_item_id, movement_type,
          unit_code, input_qty_th, base_delta_th, unit_cost_mp, total_cost_minor,
          reference_type, reference_id, notes, actor_name
        ) VALUES ($1,$2,$3,$4,'WASTAGE',$5,$6,$7,$8,$9,'WASTAGE',$10,$11,$12)
        "#,
    )
    .bind(user.tenant_id).bind(outlet_id).bind(format!("waste:{wid}")).bind(item_id)
    .bind(&uc).bind(-req.input_qty_th).bind(-base_qty).bind(avg_mp).bind(cost)
    .bind(wid).bind(&reason).bind(user.role.as_str())
    .execute(&mut *tx).await?;
    bump_inventory_cursor(&mut tx, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "INVENTORY_UPDATED");
    Ok(Json(json!({ "id": wid, "cost_minor": cost })))
}

pub async fn list_stock_ledger(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<InventoryQuery>,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let limit = q.limit.unwrap_or(200).clamp(1, 1000);
    let rows: Vec<(Uuid, Uuid, String, String, String, i64, i64, i64, String, String, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT l.id, l.inventory_item_id, ii.name, l.movement_type, l.unit_code, l.input_qty_th,
               l.base_delta_th, l.total_cost_minor, l.reference_type, l.notes, l.actor_name, l.created_at
        FROM stock_ledger l
        JOIN inventory_items ii ON ii.id = l.inventory_item_id
        WHERE l.outlet_id = $1
        ORDER BY l.created_at DESC
        LIMIT $2
        "#,
    )
    .bind(outlet_id).bind(limit).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0, "inventory_item_id": r.1, "item_name": r.2, "movement_type": r.3,
        "unit_code": r.4, "input_qty_th": r.5, "base_delta_th": r.6, "total_cost_minor": r.7,
        "reference_type": r.8, "notes": r.9, "actor_name": r.10, "created_at": r.11,
    })).collect()))
}

#[derive(Debug, Deserialize)]
pub struct StockCountItemInput {
    pub inventory_item_id: Uuid,
    pub counted_qty_th: i64,
}

#[derive(Debug, Deserialize)]
pub struct CreateStockCountReq {
    pub notes: Option<String>,
    pub items: Vec<StockCountItemInput>,
    #[serde(default)]
    pub post_immediately: bool,
}

pub async fn list_stock_counts(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, String, String, i64, i64, String, String, Option<DateTime<Utc>>, DateTime<Utc>)> = sqlx::query_as(
        "SELECT id, count_number, status, variance_cost_minor, unexplained_variance_minor, notes, counted_by, posted_at, created_at FROM stock_counts WHERE outlet_id = $1 ORDER BY created_at DESC LIMIT 100",
    )
    .bind(outlet_id).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0, "count_number": r.1, "status": r.2, "variance_cost_minor": r.3,
        "unexplained_variance_minor": r.4, "notes": r.5, "counted_by": r.6,
        "posted_at": r.7, "created_at": r.8,
    })).collect()))
}

pub async fn create_stock_count(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<CreateStockCountReq>,
) -> AppResult<Json<Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can post stock counts."));
    }
    if req.items.is_empty() {
        return Err(AppError::bad_request("EMPTY_COUNT", "Add at least one counted item."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let cid = new_id();
    let seq: i64 = sqlx::query_scalar("SELECT COUNT(*)::bigint + 1 FROM stock_counts WHERE outlet_id = $1")
        .bind(outlet_id).fetch_one(&mut *tx).await?;
    let cno = format!("CNT-{seq:05}");
    let mut total_var_cost = 0i64;
    let status = if req.post_immediately { "POSTED" } else { "DRAFT" };

    sqlx::query(
        "INSERT INTO stock_counts (id, tenant_id, outlet_id, count_number, status, variance_cost_minor, notes, counted_by, posted_at) VALUES ($1,$2,$3,$4,$5,0,$6,$7,CASE WHEN $5='POSTED' THEN now() ELSE NULL END)",
    )
    .bind(cid).bind(user.tenant_id).bind(outlet_id).bind(&cno).bind(status)
    .bind(req.notes.as_deref().unwrap_or("")).bind(user.role.as_str())
    .execute(&mut *tx).await?;

    let mut seen_count_items = HashSet::new();
    for it in &req.items {
        if !seen_count_items.insert(it.inventory_item_id) {
            return Err(AppError::bad_request(
                "DUPLICATE_ITEM",
                "Each inventory item can only appear once in a stock count.",
            ));
        }
        let (sys_qty, avg_mp, base_u): (i64, i64, String) = sqlx::query_as(
            "SELECT current_stock_th, avg_unit_cost_mp, base_unit_code FROM inventory_items WHERE id = $1 AND outlet_id = $2 FOR UPDATE",
        )
        .bind(it.inventory_item_id).bind(outlet_id).fetch_one(&mut *tx).await?;
        let counted_qty = it.counted_qty_th.max(0);
        let var_qty = counted_qty - sys_qty;
        let var_cost = cost_minor_from_mp(var_qty.abs(), avg_mp) * var_qty.signum();
        total_var_cost += var_cost;
        sqlx::query(
            "INSERT INTO stock_count_items (tenant_id, outlet_id, stock_count_id, inventory_item_id, system_qty_th, counted_qty_th, variance_qty_th, variance_cost_minor) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        )
        .bind(user.tenant_id).bind(outlet_id).bind(cid).bind(it.inventory_item_id)
        .bind(sys_qty).bind(counted_qty).bind(var_qty).bind(var_cost)
        .execute(&mut *tx).await?;

        if req.post_immediately && var_qty != 0 {
            sqlx::query("UPDATE inventory_items SET current_stock_th = $2, version = version + 1 WHERE id = $1")
                .bind(it.inventory_item_id).bind(counted_qty).execute(&mut *tx).await?;
            sqlx::query(
                r#"
                INSERT INTO stock_ledger (
                  tenant_id, outlet_id, idempotency_key, inventory_item_id, movement_type,
                  unit_code, input_qty_th, base_delta_th, unit_cost_mp, total_cost_minor,
                  reference_type, reference_id, notes, actor_name
                ) VALUES ($1,$2,$3,$4,'COUNT_VARIANCE',$5,$6,$6,$7,$8,'STOCK_COUNT',$9,$10,$11)
                "#,
            )
            .bind(user.tenant_id).bind(outlet_id).bind(format!("cnt:{cid}:{}", it.inventory_item_id))
            .bind(it.inventory_item_id).bind(&base_u).bind(var_qty).bind(avg_mp).bind(var_cost.abs())
            .bind(cid).bind(&cno).bind(user.role.as_str()).execute(&mut *tx).await?;
        }
    }
    sqlx::query("UPDATE stock_counts SET variance_cost_minor = $2 WHERE id = $1")
        .bind(cid).bind(total_var_cost).execute(&mut *tx).await?;
    if req.post_immediately {
        bump_inventory_cursor(&mut tx, outlet_id).await?;
    }
    tx.commit().await?;
    state.notify_outlet(outlet_id, "INVENTORY_UPDATED");
    Ok(Json(json!({ "id": cid, "count_number": cno, "status": status, "variance_cost_minor": total_var_cost })))
}

// =====================================================================
// AvT Variance, COGS & Stock Valuation Reports
// =====================================================================

pub async fn get_avt_variance_report(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<InventoryQuery>,
) -> AppResult<Json<Value>> {
    let (from_s, to_s, start, end) = parse_ist_date_range(q.from.as_deref(), q.to.as_deref(), Utc::now())?;
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;

    let items: Vec<(Uuid, String, String, String, i64, i64)> = sqlx::query_as(
        "SELECT id, name, item_class, base_unit_code, current_stock_th, avg_unit_cost_mp FROM inventory_items WHERE outlet_id = $1 AND is_active = TRUE ORDER BY name ASC",
    )
    .bind(outlet_id).fetch_all(&mut *tx).await?;

    // Compute opening stock purely from ledger movements strictly prior to window start (accurate for historical ranges).
    let open_rows: Vec<(Uuid, i64)> = sqlx::query_as(
        "SELECT inventory_item_id, COALESCE(SUM(base_delta_th), 0)::bigint FROM stock_ledger WHERE outlet_id = $1 AND created_at < $2 GROUP BY inventory_item_id",
    )
    .bind(outlet_id).bind(start).fetch_all(&mut *tx).await?;
    let open_map: HashMap<Uuid, i64> = open_rows.into_iter().collect();

    // Aggregate ledger movements by item & type inside window
    let mv_rows: Vec<(Uuid, String, i64)> = sqlx::query_as(
        "SELECT inventory_item_id, movement_type, COALESCE(SUM(base_delta_th), 0)::bigint FROM stock_ledger WHERE outlet_id = $1 AND created_at >= $2 AND created_at < $3 GROUP BY inventory_item_id, movement_type",
    )
    .bind(outlet_id).bind(start).bind(end).fetch_all(&mut *tx).await?;

    // Recipe coverage check: dishes sold in window with no recipe & no direct_inventory_item_id
    let missing_recipes: Vec<(Uuid, String)> = sqlx::query_as(
        r#"
        SELECT DISTINCT oi.menu_item_id, oi.item_name
        FROM order_items oi
        JOIN orders o ON o.id = oi.order_id
        LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id
        LEFT JOIN recipes r ON r.outlet_id = oi.outlet_id AND r.target_type = 'MENU_ITEM' AND r.target_id = oi.menu_item_id AND r.is_active = TRUE
        WHERE oi.outlet_id = $1 AND oi.kitchen_status <> 'VOID'
          AND oi.menu_item_id IS NOT NULL
          AND o.created_at >= $2 AND o.created_at < $3
          AND r.id IS NULL AND mi.direct_inventory_item_id IS NULL
        ORDER BY oi.item_name ASC
        LIMIT 50
        "#,
    )
    .bind(outlet_id).bind(start).bind(end).fetch_all(&mut *tx).await?;
    tx.commit().await?;

    let mut by_item: HashMap<Uuid, BTreeMap<String, i64>> = HashMap::new();
    for (iid, mtype, sum_d) in mv_rows {
        *by_item.entry(iid).or_default().entry(mtype).or_insert(0) += sum_d;
    }

    let mut rows = Vec::new();
    let mut total_unexplained_minor = 0i64;
    for (iid, name, iclass, base_u, _cur_stock, avg_mp) in items {
        let m = by_item.remove(&iid).unwrap_or_default();
        let opening = open_map.get(&iid).copied().unwrap_or(0);
        let inward = m.get("OPENING").copied().unwrap_or(0)
            + m.get("GRN").copied().unwrap_or(0)
            + m.get("DIRECT_PURCHASE").copied().unwrap_or(0)
            + m.get("PURCHASE_RETURN").copied().unwrap_or(0)
            + m.get("TRANSFER_IN").copied().unwrap_or(0)
            + m.get("TRANSFER_OUT").copied().unwrap_or(0)
            + m.get("PRODUCTION_OUTPUT").copied().unwrap_or(0);
        let theoretical = -(m.get("SALE_DEPLETION").copied().unwrap_or(0) + m.get("PRODUCTION_CONSUME").copied().unwrap_or(0))
            - m.get("REFUND_RESTOCK").copied().unwrap_or(0);
        let waste = -m.get("WASTAGE").copied().unwrap_or(0);
        let closing = opening + m.values().sum::<i64>();
        let avt = compute_avt(opening, inward, closing, theoretical, waste, avg_mp);
        total_unexplained_minor += avt.unexplained_variance_minor;
        rows.push(json!({
            "inventory_item_id": iid,
            "name": name,
            "item_class": iclass,
            "base_unit_code": base_u,
            "opening_th": opening,
            "inward_net_th": inward,
            "closing_th": closing,
            "actual_usage_th": avt.actual_usage_th,
            "theoretical_usage_th": avt.theoretical_usage_th,
            "logged_wastage_th": avt.logged_wastage_th,
            "unexplained_variance_th": avt.unexplained_variance_th,
            "unexplained_variance_minor": avt.unexplained_variance_minor,
        }));
    }

    let missing_list: Vec<Value> = missing_recipes
        .into_iter()
        .map(|(id, name)| json!({ "menu_item_id": id, "item_name": name }))
        .collect();
    Ok(Json(json!({
        "from_date": from_s,
        "to_date": to_s,
        "total_unexplained_variance_minor": total_unexplained_minor,
        "missing_recipe_items": missing_list,
        "rows": rows,
    })))
}

pub async fn get_cogs_report(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<InventoryQuery>,
) -> AppResult<Json<Value>> {
    let (from_s, to_s, start, end) = parse_ist_date_range(q.from.as_deref(), q.to.as_deref(), Utc::now())?;
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT movement_type, COALESCE(SUM(total_cost_minor), 0)::bigint FROM stock_ledger WHERE outlet_id = $1 AND created_at >= $2 AND created_at < $3 GROUP BY movement_type",
    )
    .bind(outlet_id).bind(start).bind(end).fetch_all(&mut *tx).await?;
    let revenue: i64 = sqlx::query_scalar(
        r#"
        SELECT COALESCE(SUM(
          CASE WHEN invoice_type = 'CREDIT_NOTE' THEN -(subtotal_minor - discount_minor)
               ELSE (subtotal_minor - discount_minor) END
        ), 0)::bigint
        FROM invoices
        WHERE outlet_id = $1 AND status <> 'CANCELLED' AND created_at >= $2 AND created_at < $3
        "#,
    )
    .bind(outlet_id).bind(start).bind(end).fetch_one(&mut *tx).await?;
    tx.commit().await?;

    let map: HashMap<String, i64> = rows.into_iter().collect();
    let sale_cost = map.get("SALE_DEPLETION").copied().unwrap_or(0);
    let refund_cost = map.get("REFUND_RESTOCK").copied().unwrap_or(0);
    let waste_cost = map.get("WASTAGE").copied().unwrap_or(0);
    let net_cogs = (sale_cost - refund_cost).max(0);
    let pct_bps = if revenue > 0 { ((net_cogs as i128 * 10_000) / revenue as i128) as i64 } else { 0 };
    Ok(Json(json!({
        "from_date": from_s,
        "to_date": to_s,
        "net_sales_minor": revenue,
        "cogs_minor": net_cogs,
        "wastage_cost_minor": waste_cost,
        "food_cost_pct_bps": pct_bps,
    })))
}

pub async fn get_stock_valuation(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(String, i64, i64)> = sqlx::query_as(
        "SELECT category, COUNT(*)::bigint, COALESCE(SUM(CASE WHEN current_stock_th > 0 THEN ROUND(current_stock_th::numeric * avg_unit_cost_mp::numeric / 1000000)::bigint ELSE 0 END), 0)::bigint FROM inventory_items WHERE outlet_id = $1 AND is_active = TRUE GROUP BY category ORDER BY category ASC",
    )
    .bind(outlet_id).fetch_all(&mut *tx).await?;
    let expiring: Vec<(Uuid, String, String, Option<NaiveDate>, i64)> = sqlx::query_as(
        "SELECT b.id, ii.name, b.batch_code, b.expiry_date, b.remaining_qty_th FROM stock_batches b JOIN inventory_items ii ON ii.id = b.inventory_item_id WHERE b.outlet_id = $1 AND b.remaining_qty_th > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date <= ((now() AT TIME ZONE 'Asia/Kolkata')::date + 7) ORDER BY b.expiry_date ASC LIMIT 30",
    )
    .bind(outlet_id).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    let total_val: i64 = rows.iter().map(|r| r.2).sum();
    Ok(Json(json!({
        "total_valuation_minor": total_val,
        "categories": rows.into_iter().map(|(cat, cnt, val)| json!({ "category": cat, "item_count": cnt, "value_minor": val })).collect::<Vec<_>>(),
        "expiring_soon": expiring.into_iter().map(|r| json!({ "batch_id": r.0, "item_name": r.1, "batch_code": r.2, "expiry_date": r.3, "remaining_qty_th": r.4 })).collect::<Vec<_>>(),
    })))
}

// =====================================================================
// Sync Bundle for Decoupled POS Terminals (Sent ONLY when TRACKED)
// =====================================================================

pub async fn load_inventory_bundle(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
) -> AppResult<Option<Value>> {
    let mode: String = sqlx::query_scalar(
        "SELECT inventory_mode FROM outlet_settings WHERE outlet_id = $1",
    )
    .bind(outlet_id)
    .fetch_optional(&mut **tx)
    .await?
    .unwrap_or_else(|| "DISABLED".into());
    if mode != "TRACKED" {
        return Ok(None);
    }

    let items: Vec<(Uuid, String, String, String, String, i64, i64, i64, bool, i64)> = sqlx::query_as(
        "SELECT id, name, category, item_class, base_unit_code, current_stock_th, reorder_level_th, avg_unit_cost_mp, track_expiry, version FROM inventory_items WHERE outlet_id = $1 AND is_active = TRUE",
    )
    .bind(outlet_id).fetch_all(&mut **tx).await?;
    let units: Vec<(Uuid, String, i64)> = sqlx::query_as(
        "SELECT inventory_item_id, unit_code, factor_to_base_th FROM inventory_item_units WHERE outlet_id = $1",
    )
    .bind(outlet_id).fetch_all(&mut **tx).await?;
    let recs: Vec<(Uuid, String, Uuid, i64, String, i64)> = sqlx::query_as(
        "SELECT id, target_type, target_id, yield_qty_th, yield_unit_code, version FROM recipes WHERE outlet_id = $1 AND is_active = TRUE",
    )
    .bind(outlet_id).fetch_all(&mut **tx).await?;
    let lines: Vec<(Uuid, Uuid, String, i64, i64, i32)> = sqlx::query_as(
        "SELECT recipe_id, inventory_item_id, unit_code, input_qty_th, base_qty_th, yield_loss_bps FROM recipe_lines WHERE outlet_id = $1",
    )
    .bind(outlet_id).fetch_all(&mut **tx).await?;

    let mut seen_items = HashSet::new();
    let item_json: Vec<Value> = items.into_iter().filter(|m| seen_items.insert(m.0)).map(|m| json!({
        "id": m.0, "name": m.1, "category": m.2, "item_class": m.3,
        "base_unit_code": m.4, "cloud_stock_th": m.5, "reorder_level_th": m.6,
        "avg_unit_cost_mp": m.7, "track_expiry": m.8, "version": m.9,
    })).collect();

    Ok(Some(json!({
        "inventory_items": item_json,
        "inventory_item_units": units.into_iter().map(|u| json!({
            "inventory_item_id": u.0, "unit_code": u.1, "factor_to_base_th": u.2,
        })).collect::<Vec<_>>(),
        "recipes": recs.into_iter().map(|r| json!({
            "id": r.0, "target_type": r.1, "target_id": r.2,
            "yield_qty_th": r.3, "yield_unit_code": r.4, "version": r.5,
        })).collect::<Vec<_>>(),
        "recipe_lines": lines.into_iter().map(|l| json!({
            "recipe_id": l.0, "inventory_item_id": l.1, "unit_code": l.2,
            "input_qty_th": l.3, "base_qty_th": l.4, "yield_loss_bps": l.5,
        })).collect::<Vec<_>>(),
    })))
}
