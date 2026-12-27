use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::auth::{extract_client_ip, StationAuth, TenantUser};
use crate::db::{begin_admin_tx, begin_tenant_tx, record_audit};
use crate::domain::new_id;
use crate::error::{AppError, AppResult};
use crate::routes::master_station::verify_station_pop;
use crate::services::outlet_defaults::ensure_outlet_defaults;
use crate::state::AppState;

// =====================================================================
// DTOs
// =====================================================================

#[derive(Debug, Serialize, FromRow)]
pub struct MenuCategoryDto {
    pub id: Uuid,
    pub scope_outlet_id: Option<Uuid>,
    pub parent_id: Option<Uuid>,
    pub name: String,
    pub description: String,
    pub display_order: i16,
    pub is_active: bool,
    pub version: i64,
}

#[derive(Debug, Deserialize)]
pub struct UpsertCategoryRequest {
    pub scope_outlet_id: Option<Uuid>,
    pub parent_id: Option<Uuid>,
    pub name: String,
    pub description: Option<String>,
    pub display_order: Option<i16>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct MenuItemDto {
    pub id: Uuid,
    pub scope_outlet_id: Option<Uuid>,
    pub category_id: Uuid,
    pub category_name: String,
    pub name: String,
    pub short_code: Option<String>,
    pub description: String,
    pub dietary_type: String,
    pub base_price_minor: i64,
    pub container_charge_minor: i64,
    pub tax_group_id: Option<Uuid>,
    pub hsn_sac_code: Option<String>,
    pub kitchen_station: String,
    pub modifiers_json: serde_json::Value,
    pub schedule_json: Option<serde_json::Value>,
    pub external_code: Option<String>,
    pub is_active: bool,
    pub version: i64,
}

#[derive(Debug, Serialize, FromRow)]
pub struct OutletMergedMenuItemDto {
    pub id: Uuid,
    pub scope_outlet_id: Option<Uuid>,
    pub category_id: Uuid,
    pub category_name: String,
    pub name: String,
    pub short_code: Option<String>,
    pub description: String,
    pub dietary_type: String,
    pub base_price_minor: i64,
    pub effective_price_minor: i64,
    pub container_charge_minor: i64,
    pub tax_group_id: Option<Uuid>,
    pub hsn_sac_code: Option<String>,
    pub kitchen_station: String,
    pub modifiers_json: serde_json::Value,
    pub schedule_json: Option<serde_json::Value>,
    pub is_available: bool,
    pub is_active: bool,
    pub outlet_enabled: bool,
    pub has_override: bool,
    pub version: i64,
}

#[derive(Debug, Serialize, FromRow)]
pub struct ItemPriceOverrideDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub item_id: Uuid,
    pub section_id: Option<Uuid>,
    pub channel_code: Option<String>,
    pub price_minor: i64,
}

#[derive(Debug, Deserialize)]
pub struct UpsertMenuItemRequest {
    pub scope_outlet_id: Option<Uuid>,
    pub category_id: Uuid,
    pub name: String,
    pub short_code: Option<String>,
    pub description: Option<String>,
    pub dietary_type: Option<String>,
    pub base_price_minor: i64,
    pub container_charge_minor: Option<i64>,
    pub tax_group_id: Option<Uuid>,
    pub hsn_sac_code: Option<String>,
    pub kitchen_station: Option<String>,
    pub modifiers_json: Option<serde_json::Value>,
    pub schedule_json: Option<serde_json::Value>,
    pub external_code: Option<String>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct OutletItemOverrideRequest {
    pub price_minor: Option<i64>,
    pub clear_price: Option<bool>,
    pub tax_group_id: Option<Uuid>,
    pub clear_tax_group: Option<bool>,
    pub kitchen_station: Option<String>,
    pub clear_station: Option<bool>,
    pub is_available: Option<bool>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct PriceOverrideEntry {
    pub section_id: Option<Uuid>,
    pub channel_code: Option<String>,
    pub price_minor: i64,
}

#[derive(Debug, Deserialize)]
pub struct ReplaceItemPricesRequest {
    pub overrides: Vec<PriceOverrideEntry>,
}

#[derive(Debug, Deserialize)]
pub struct BulkPushCatalogRequest {
    pub outlet_ids: Option<Vec<Uuid>>,
    pub item_ids: Option<Vec<Uuid>>,
}

#[derive(Debug, Deserialize)]
pub struct OutletMenuVisibilityRequest {
    pub item_ids: Vec<Uuid>,
    pub is_active: bool,
}

#[derive(Debug, Deserialize)]
pub struct DeviceItemAvailabilityRequest {
    pub item_id: Uuid,
    pub is_available: bool,
}

#[derive(Debug, Serialize)]
pub struct CatalogBundle {
    pub menu_mode: String,
    pub categories: Vec<MenuCategoryDto>,
    pub items: Vec<OutletMergedMenuItemDto>,
    pub price_overrides: Vec<ItemPriceOverrideDto>,
}

// =====================================================================
// Helpers
// =====================================================================

pub(crate) fn normalize_dietary_type(raw: Option<&str>) -> AppResult<&'static str> {
    match raw.unwrap_or("VEG").trim().to_ascii_uppercase().as_str() {
        "VEG" | "VEGETARIAN" => Ok("VEG"),
        "NON_VEG" | "NON-VEG" | "NONVEG" | "NV" => Ok("NON_VEG"),
        "EGG" | "EGGETARIAN" => Ok("EGG"),
        other => Err(AppError::bad_request(
            "INVALID_DIETARY_TYPE",
            format!("Unsupported dietary type '{other}'. Use VEG, NON_VEG, or EGG."),
        )),
    }
}

pub(crate) fn validate_modifiers_json(val: &serde_json::Value) -> AppResult<()> {
    if !val.is_array() {
        return Err(AppError::bad_request(
            "INVALID_MODIFIERS",
            "modifiers_json must be a JSON array of modifier groups.",
        ));
    }
    for group in val.as_array().unwrap() {
        let name = group.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
        if name.is_empty() {
            return Err(AppError::bad_request("INVALID_MODIFIERS", "Every modifier group must have a name."));
        }
        let min_sel = group.get("min_select").and_then(|v| v.as_i64()).unwrap_or(0);
        let max_sel = group.get("max_select").and_then(|v| v.as_i64()).unwrap_or(1);
        if min_sel < 0 || max_sel < min_sel {
            return Err(AppError::bad_request("INVALID_MODIFIERS", format!("Invalid min/max selection on modifier group '{name}'.")));
        }
    }
    Ok(())
}

async fn bump_tenant_catalog_cursors(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    only_outlets: Option<&[Uuid]>,
) -> AppResult<Vec<Uuid>> {
    let outlet_ids: Vec<Uuid> = match only_outlets {
        Some(list) if !list.is_empty() => {
            sqlx::query_scalar("SELECT id FROM outlets WHERE tenant_id = $1 AND id = ANY($2)")
                .bind(tenant_id)
                .bind(list)
                .fetch_all(&mut **tx)
                .await?
        }
        _ => {
            sqlx::query_scalar("SELECT id FROM outlets WHERE tenant_id = $1")
                .bind(tenant_id)
                .fetch_all(&mut **tx)
                .await?
        }
    };

    for oid in &outlet_ids {
        ensure_outlet_defaults(tx, tenant_id, *oid).await?;
        sqlx::query(
            "UPDATE outlet_sync_cursors SET catalog_version = catalog_version + 1 WHERE outlet_id = $1",
        )
        .bind(*oid)
        .execute(&mut **tx)
        .await?;
    }
    Ok(outlet_ids)
}

async fn bump_single_outlet_catalog_cursor(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
) -> AppResult<i64> {
    ensure_outlet_defaults(tx, tenant_id, outlet_id).await?;
    let ver: i64 = sqlx::query_scalar(
        "UPDATE outlet_sync_cursors SET catalog_version = catalog_version + 1 WHERE outlet_id = $1 RETURNING catalog_version",
    )
    .bind(outlet_id)
    .fetch_one(&mut **tx)
    .await?;
    Ok(ver)
}

pub async fn load_catalog_bundle(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
) -> AppResult<CatalogBundle> {
    let menu_mode: String = sqlx::query_scalar(
        "SELECT menu_mode::text FROM outlets WHERE id = $1",
    )
    .bind(outlet_id)
    .fetch_optional(&mut **tx)
    .await?
    .unwrap_or_else(|| "INHERIT_MASTER".into());

    let categories = sqlx::query_as::<_, MenuCategoryDto>(
        r#"
        SELECT id, scope_outlet_id, parent_id, name, description, display_order, is_active, version
        FROM menu_categories
        WHERE tenant_id = $1
          AND (scope_outlet_id IS NULL OR scope_outlet_id = $2)
        ORDER BY display_order ASC, name ASC
        "#,
    )
    .bind(tenant_id)
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let items = sqlx::query_as::<_, OutletMergedMenuItemDto>(
        r#"
        SELECT
          mi.id,
          mi.scope_outlet_id,
          mi.category_id,
          mc.name AS category_name,
          mi.name,
          mi.short_code,
          mi.description,
          mi.dietary_type,
          mi.base_price_minor,
          COALESCE(ov.price_minor, mi.base_price_minor) AS effective_price_minor,
          mi.container_charge_minor,
          COALESCE(ov.tax_group_id, mi.tax_group_id) AS tax_group_id,
          mi.hsn_sac_code,
          COALESCE(ov.kitchen_station, mi.kitchen_station) AS kitchen_station,
          mi.modifiers_json,
          mi.schedule_json,
          COALESCE(ov.is_available, TRUE) AS is_available,
          (mi.is_active AND CASE
            WHEN mi.scope_outlet_id = $2 THEN TRUE
            WHEN $3 = 'CUSTOM' THEN COALESCE(ov.is_active, FALSE)
            ELSE COALESCE(ov.is_active, TRUE)
          END) AS is_active,
          CASE
            WHEN mi.scope_outlet_id = $2 THEN TRUE
            WHEN $3 = 'CUSTOM' THEN COALESCE(ov.is_active, FALSE)
            ELSE COALESCE(ov.is_active, TRUE)
          END AS outlet_enabled,
          (ov.item_id IS NOT NULL) AS has_override,
          GREATEST(mi.version, COALESCE(ov.version, 0)) AS version
        FROM menu_items mi
        JOIN menu_categories mc ON mc.id = mi.category_id
        LEFT JOIN outlet_item_overrides ov
          ON ov.item_id = mi.id AND ov.outlet_id = $2
        WHERE mi.tenant_id = $1
          AND (mi.scope_outlet_id IS NULL OR mi.scope_outlet_id = $2)
          AND (
            $3 = 'INHERIT_MASTER'
            OR mi.scope_outlet_id = $2
            OR ov.item_id IS NOT NULL
          )
        ORDER BY mc.display_order ASC, mi.name ASC
        "#,
    )
    .bind(tenant_id)
    .bind(outlet_id)
    .bind(&menu_mode)
    .fetch_all(&mut **tx)
    .await?;

    let price_overrides = sqlx::query_as::<_, ItemPriceOverrideDto>(
        r#"
        SELECT id, outlet_id, item_id, section_id, channel_code, price_minor
        FROM item_price_overrides
        WHERE outlet_id = $1
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    Ok(CatalogBundle {
        menu_mode,
        categories,
        items,
        price_overrides,
    })
}

// =====================================================================
// Category Endpoints (Tenant Master Menu)
// =====================================================================

pub async fn list_categories(
    State(state): State<AppState>,
    user: TenantUser,
) -> AppResult<Json<Vec<MenuCategoryDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows = sqlx::query_as::<_, MenuCategoryDto>(
        "SELECT id, scope_outlet_id, parent_id, name, description, display_order, is_active, version FROM menu_categories WHERE scope_outlet_id IS NULL ORDER BY display_order ASC, name ASC",
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn create_category(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Json(req): Json<UpsertCategoryRequest>,
) -> AppResult<(StatusCode, Json<MenuCategoryDto>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can edit categories"));
    }
    let name = req.name.trim();
    if name.len() < 2 || name.len() > 80 {
        return Err(AppError::bad_request("INVALID_NAME", "Category name must be 2–80 characters."));
    }
    let id = new_id();
    let desc = req.description.as_deref().unwrap_or("").trim();
    let order = req.display_order.unwrap_or(1).max(0);
    let is_active = req.is_active.unwrap_or(true);

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let dto = sqlx::query_as::<_, MenuCategoryDto>(
        r#"
        INSERT INTO menu_categories (id, tenant_id, scope_outlet_id, parent_id, name, description, display_order, is_active, version)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1)
        RETURNING id, scope_outlet_id, parent_id, name, description, display_order, is_active, version
        "#,
    )
    .bind(id)
    .bind(user.tenant_id)
    .bind(req.scope_outlet_id)
    .bind(req.parent_id)
    .bind(name)
    .bind(desc)
    .bind(order)
    .bind(is_active)
    .fetch_one(&mut *tx)
    .await?;

    let notified = match req.scope_outlet_id {
        Some(oid) => {
            let _ = bump_single_outlet_catalog_cursor(&mut tx, user.tenant_id, oid).await?;
            vec![oid]
        }
        None => bump_tenant_catalog_cursors(&mut tx, user.tenant_id, None).await?,
    };
    record_audit(
        &mut tx,
        Some(user.tenant_id),
        None,
        Some(user.user_id),
        Some(user.role.as_str()),
        "MENU_CATEGORY_CREATE",
        "menu_category",
        Some(id),
        serde_json::json!({ "name": name }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    for oid in notified {
        state.notify_outlet(oid, "CATALOG_UPDATED");
    }
    Ok((StatusCode::CREATED, Json(dto)))
}

pub async fn update_category(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(cat_id): Path<Uuid>,
    Json(req): Json<UpsertCategoryRequest>,
) -> AppResult<Json<MenuCategoryDto>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can edit categories"));
    }
    let name = req.name.trim();
    if name.len() < 2 || name.len() > 80 {
        return Err(AppError::bad_request("INVALID_NAME", "Category name must be 2–80 characters."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let dto = sqlx::query_as::<_, MenuCategoryDto>(
        r#"
        UPDATE menu_categories SET
          parent_id     = $2,
          name          = $3,
          description   = COALESCE($4, description),
          display_order = COALESCE($5, display_order),
          is_active     = COALESCE($6, is_active),
          version       = version + 1
        WHERE id = $1
        RETURNING id, scope_outlet_id, parent_id, name, description, display_order, is_active, version
        "#,
    )
    .bind(cat_id)
    .bind(req.parent_id)
    .bind(name)
    .bind(req.description.as_deref().map(str::trim))
    .bind(req.display_order)
    .bind(req.is_active)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("CATEGORY_NOT_FOUND", "Category not found"))?;

    let notified = bump_tenant_catalog_cursors(&mut tx, user.tenant_id, None).await?;
    record_audit(
        &mut tx,
        Some(user.tenant_id),
        None,
        Some(user.user_id),
        Some(user.role.as_str()),
        "MENU_CATEGORY_UPDATE",
        "menu_category",
        Some(cat_id),
        serde_json::json!({ "name": name }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    for oid in notified {
        state.notify_outlet(oid, "CATALOG_UPDATED");
    }
    Ok(Json(dto))
}

pub async fn delete_category(
    State(state): State<AppState>,
    user: TenantUser,
    Path(cat_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can delete categories"));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let item_count: i64 = sqlx::query_scalar("SELECT COUNT(*)::bigint FROM menu_items WHERE category_id = $1")
        .bind(cat_id)
        .fetch_one(&mut *tx)
        .await?;
    if item_count > 0 {
        return Err(AppError::conflict(
            "CATEGORY_NOT_EMPTY",
            "Move or delete items inside this category before removing it.",
        ));
    }
    let res = sqlx::query("DELETE FROM menu_categories WHERE id = $1")
        .bind(cat_id)
        .execute(&mut *tx)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::not_found("CATEGORY_NOT_FOUND", "Category not found"));
    }
    let notified = bump_tenant_catalog_cursors(&mut tx, user.tenant_id, None).await?;
    tx.commit().await?;
    for oid in notified {
        state.notify_outlet(oid, "CATALOG_UPDATED");
    }
    Ok(StatusCode::NO_CONTENT)
}

// =====================================================================
// Master Item Endpoints
// =====================================================================

pub async fn list_items(
    State(state): State<AppState>,
    user: TenantUser,
) -> AppResult<Json<Vec<MenuItemDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows = sqlx::query_as::<_, MenuItemDto>(
        r#"
        SELECT
          mi.id, mi.scope_outlet_id, mi.category_id, mc.name AS category_name, mi.name, mi.short_code, mi.description,
          mi.dietary_type, mi.base_price_minor, mi.container_charge_minor, mi.tax_group_id,
          mi.hsn_sac_code, mi.kitchen_station, mi.modifiers_json, mi.schedule_json,
          mi.external_code, mi.is_active, mi.version
        FROM menu_items mi
        JOIN menu_categories mc ON mc.id = mi.category_id
        WHERE mi.scope_outlet_id IS NULL
        ORDER BY mc.display_order ASC, mi.name ASC
        "#,
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn create_item(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Json(req): Json<UpsertMenuItemRequest>,
) -> AppResult<(StatusCode, Json<MenuItemDto>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can create menu items"));
    }
    let name = req.name.trim();
    if name.len() < 2 || name.len() > 120 {
        return Err(AppError::bad_request("INVALID_NAME", "Item name must be 2–120 characters."));
    }
    if req.base_price_minor < 0 {
        return Err(AppError::bad_request("INVALID_PRICE", "Price cannot be negative."));
    }
    let dietary = normalize_dietary_type(req.dietary_type.as_deref())?;
    let modifiers = req.modifiers_json.unwrap_or_else(|| serde_json::json!([]));
    validate_modifiers_json(&modifiers)?;

    let id = new_id();
    let short_code = req.short_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let station = req.kitchen_station.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("KITCHEN");

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    sqlx::query(
        r#"
        INSERT INTO menu_items
          (id, tenant_id, scope_outlet_id, category_id, name, short_code, description, dietary_type,
           base_price_minor, container_charge_minor, tax_group_id, hsn_sac_code,
           kitchen_station, modifiers_json, schedule_json, external_code, is_active, version)
        VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, 1)
        "#,
    )
    .bind(id)
    .bind(user.tenant_id)
    .bind(req.scope_outlet_id)
    .bind(req.category_id)
    .bind(name)
    .bind(short_code)
    .bind(req.description.as_deref().unwrap_or("").trim())
    .bind(dietary)
    .bind(req.base_price_minor)
    .bind(req.container_charge_minor.unwrap_or(0).max(0))
    .bind(req.tax_group_id)
    .bind(req.hsn_sac_code.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(station)
    .bind(&modifiers)
    .bind(req.schedule_json.as_ref())
    .bind(req.external_code.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.is_active.unwrap_or(true))
    .execute(&mut *tx)
    .await?;

    let dto = sqlx::query_as::<_, MenuItemDto>(
        r#"
        SELECT
          mi.id, mi.scope_outlet_id, mi.category_id, mc.name AS category_name, mi.name, mi.short_code, mi.description,
          mi.dietary_type, mi.base_price_minor, mi.container_charge_minor, mi.tax_group_id,
          mi.hsn_sac_code, mi.kitchen_station, mi.modifiers_json, mi.schedule_json,
          mi.external_code, mi.is_active, mi.version
        FROM menu_items mi
        JOIN menu_categories mc ON mc.id = mi.category_id
        WHERE mi.id = $1
        "#,
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;

    let notified = match req.scope_outlet_id {
        Some(oid) => {
            let _ = bump_single_outlet_catalog_cursor(&mut tx, user.tenant_id, oid).await?;
            vec![oid]
        }
        None => bump_tenant_catalog_cursors(&mut tx, user.tenant_id, None).await?,
    };
    record_audit(
        &mut tx,
        Some(user.tenant_id),
        None,
        Some(user.user_id),
        Some(user.role.as_str()),
        "MENU_ITEM_CREATE",
        "menu_item",
        Some(id),
        serde_json::json!({ "name": name, "base_price_minor": req.base_price_minor }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    for oid in notified {
        state.notify_outlet(oid, "CATALOG_UPDATED");
    }
    Ok((StatusCode::CREATED, Json(dto)))
}

pub async fn update_item(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(item_id): Path<Uuid>,
    Json(req): Json<UpsertMenuItemRequest>,
) -> AppResult<Json<MenuItemDto>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can edit menu items"));
    }
    let name = req.name.trim();
    if name.len() < 2 || name.len() > 120 {
        return Err(AppError::bad_request("INVALID_NAME", "Item name must be 2–120 characters."));
    }
    if req.base_price_minor < 0 {
        return Err(AppError::bad_request("INVALID_PRICE", "Price cannot be negative."));
    }
    let dietary = normalize_dietary_type(req.dietary_type.as_deref())?;
    let modifiers = req.modifiers_json.unwrap_or_else(|| serde_json::json!([]));
    validate_modifiers_json(&modifiers)?;

    let short_code = req.short_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let station = req.kitchen_station.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("KITCHEN");

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let updated = sqlx::query(
        r#"
        UPDATE menu_items SET
          category_id            = $2,
          name                   = $3,
          short_code             = $4,
          description            = COALESCE($5, description),
          dietary_type           = $6,
          base_price_minor       = $7,
          container_charge_minor = COALESCE($8, container_charge_minor),
          tax_group_id           = $9,
          hsn_sac_code           = $10,
          kitchen_station        = $11,
          modifiers_json         = $12,
          schedule_json          = $13,
          external_code          = $14,
          is_active              = COALESCE($15, is_active),
          version                = version + 1
        WHERE id = $1
        "#,
    )
    .bind(item_id)
    .bind(req.category_id)
    .bind(name)
    .bind(short_code)
    .bind(req.description.as_deref().map(str::trim))
    .bind(dietary)
    .bind(req.base_price_minor)
    .bind(req.container_charge_minor)
    .bind(req.tax_group_id)
    .bind(req.hsn_sac_code.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(station)
    .bind(&modifiers)
    .bind(req.schedule_json.as_ref())
    .bind(req.external_code.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.is_active)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(AppError::not_found("ITEM_NOT_FOUND", "Menu item not found"));
    }

    let dto = sqlx::query_as::<_, MenuItemDto>(
        r#"
        SELECT
          mi.id, mi.scope_outlet_id, mi.category_id, mc.name AS category_name, mi.name, mi.short_code, mi.description,
          mi.dietary_type, mi.base_price_minor, mi.container_charge_minor, mi.tax_group_id,
          mi.hsn_sac_code, mi.kitchen_station, mi.modifiers_json, mi.schedule_json,
          mi.external_code, mi.is_active, mi.version
        FROM menu_items mi
        JOIN menu_categories mc ON mc.id = mi.category_id
        WHERE mi.id = $1
        "#,
    )
    .bind(item_id)
    .fetch_one(&mut *tx)
    .await?;

    let notified = match dto.scope_outlet_id {
        Some(oid) => {
            let _ = bump_single_outlet_catalog_cursor(&mut tx, user.tenant_id, oid).await?;
            vec![oid]
        }
        None => bump_tenant_catalog_cursors(&mut tx, user.tenant_id, None).await?,
    };
    record_audit(
        &mut tx,
        Some(user.tenant_id),
        None,
        Some(user.user_id),
        Some(user.role.as_str()),
        "MENU_ITEM_UPDATE",
        "menu_item",
        Some(item_id),
        serde_json::json!({ "name": name, "base_price_minor": req.base_price_minor }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    for oid in notified {
        state.notify_outlet(oid, "CATALOG_UPDATED");
    }
    Ok(Json(dto))
}

pub async fn delete_item(
    State(state): State<AppState>,
    user: TenantUser,
    Path(item_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can delete menu items"));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let res = sqlx::query("DELETE FROM menu_items WHERE id = $1")
        .bind(item_id)
        .execute(&mut *tx)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::not_found("ITEM_NOT_FOUND", "Menu item not found"));
    }
    let notified = bump_tenant_catalog_cursors(&mut tx, user.tenant_id, None).await?;
    tx.commit().await?;
    for oid in notified {
        state.notify_outlet(oid, "CATALOG_UPDATED");
    }
    Ok(StatusCode::NO_CONTENT)
}

// =====================================================================
// Outlet Merged Menu, Overrides, Bulk Push & Device 86 Toggle
// =====================================================================

pub async fn get_outlet_menu(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<CatalogBundle>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let bundle = load_catalog_bundle(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    Ok(Json(bundle))
}

pub async fn upsert_outlet_item_override(
    State(state): State<AppState>,
    user: TenantUser,
    Path((outlet_id, item_id)): Path<(Uuid, Uuid)>,
    Json(req): Json<OutletItemOverrideRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    if req.price_minor.is_some_and(|p| p < 0) {
        return Err(AppError::bad_request("INVALID_PRICE", "Override price cannot be negative."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    sqlx::query(
        r#"
        INSERT INTO outlet_item_overrides
          (outlet_id, item_id, tenant_id, price_minor, tax_group_id, kitchen_station, is_available, is_active, version)
        VALUES
          ($1, $2, $3, CASE WHEN $4 THEN NULL ELSE $5 END, CASE WHEN $6 THEN NULL ELSE $7 END, CASE WHEN $8 THEN NULL ELSE $9 END, COALESCE($10, TRUE), COALESCE($11, TRUE), 1)
        ON CONFLICT (outlet_id, item_id) DO UPDATE SET
          price_minor     = CASE WHEN $4 THEN NULL WHEN $5 IS NOT NULL THEN $5 ELSE outlet_item_overrides.price_minor END,
          tax_group_id    = CASE WHEN $6 THEN NULL WHEN $7 IS NOT NULL THEN $7 ELSE outlet_item_overrides.tax_group_id END,
          kitchen_station = CASE WHEN $8 THEN NULL WHEN $9 IS NOT NULL THEN $9 ELSE outlet_item_overrides.kitchen_station END,
          is_available    = COALESCE($10, outlet_item_overrides.is_available),
          is_active       = COALESCE($11, outlet_item_overrides.is_active),
          version         = outlet_item_overrides.version + 1
        "#,
    )
    .bind(outlet_id)
    .bind(item_id)
    .bind(user.tenant_id)
    .bind(req.clear_price.unwrap_or(false))
    .bind(req.price_minor)
    .bind(req.clear_tax_group.unwrap_or(false))
    .bind(req.tax_group_id)
    .bind(req.clear_station.unwrap_or(false))
    .bind(req.kitchen_station.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.is_available)
    .bind(req.is_active)
    .execute(&mut *tx)
    .await?;

    let ver = bump_single_outlet_catalog_cursor(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
    Ok(Json(serde_json::json!({ "ok": true, "catalog_version": ver })))
}

pub async fn replace_item_price_overrides(
    State(state): State<AppState>,
    user: TenantUser,
    Path((outlet_id, item_id)): Path<(Uuid, Uuid)>,
    Json(req): Json<ReplaceItemPricesRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    sqlx::query("DELETE FROM item_price_overrides WHERE outlet_id = $1 AND item_id = $2")
        .bind(outlet_id)
        .bind(item_id)
        .execute(&mut *tx)
        .await?;

    for entry in &req.overrides {
        let ch = entry
            .channel_code
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_ascii_uppercase());
        if entry.section_id.is_none() && ch.is_none() {
            return Err(AppError::bad_request(
                "INVALID_OVERRIDE",
                "Each price override requires a floor area or an order channel.",
            ));
        }
        if entry.price_minor < 0 {
            return Err(AppError::bad_request("INVALID_PRICE", "Override price cannot be negative."));
        }
        if let Some(sec_id) = entry.section_id {
            let valid_sec: Option<(Uuid,)> = sqlx::query_as(
                "SELECT id FROM floor_sections WHERE id = $1 AND outlet_id = $2",
            )
            .bind(sec_id)
            .bind(outlet_id)
            .fetch_optional(&mut *tx)
            .await?;
            if valid_sec.is_none() {
                return Err(AppError::bad_request(
                    "INVALID_SECTION",
                    "Floor area does not belong to this outlet.",
                ));
            }
        }
        sqlx::query(
            r#"
            INSERT INTO item_price_overrides (id, tenant_id, outlet_id, item_id, section_id, channel_code, price_minor)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            "#,
        )
        .bind(new_id())
        .bind(user.tenant_id)
        .bind(outlet_id)
        .bind(item_id)
        .bind(entry.section_id)
        .bind(ch)
        .bind(entry.price_minor)
        .execute(&mut *tx)
        .await?;
    }

    let ver = bump_single_outlet_catalog_cursor(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
    Ok(Json(serde_json::json!({ "ok": true, "catalog_version": ver })))
}

pub async fn promote_item_to_master(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(item_id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can promote items to Master Menu."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let cat_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT category_id FROM menu_items WHERE id = $1 AND tenant_id = $2",
    )
    .bind(item_id)
    .bind(user.tenant_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(cat_id) = cat_id else {
        return Err(AppError::not_found("ITEM_NOT_FOUND", "Menu item not found"));
    };
    sqlx::query("UPDATE menu_categories SET scope_outlet_id = NULL, version = version + 1 WHERE id = $1")
        .bind(cat_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE menu_items SET scope_outlet_id = NULL, version = version + 1 WHERE id = $1")
        .bind(item_id)
        .execute(&mut *tx)
        .await?;
    let notified = bump_tenant_catalog_cursors(&mut tx, user.tenant_id, None).await?;
    record_audit(
        &mut tx,
        Some(user.tenant_id),
        None,
        Some(user.user_id),
        Some(user.role.as_str()),
        "MENU_ITEM_PROMOTE_MASTER",
        "menu_item",
        Some(item_id),
        serde_json::json!({}),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    for oid in notified {
        state.notify_outlet(oid, "CATALOG_UPDATED");
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn set_outlet_menu_visibility(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<OutletMenuVisibilityRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    for item_id in &req.item_ids {
        sqlx::query(
            r#"
            INSERT INTO outlet_item_overrides (outlet_id, item_id, tenant_id, is_active, version)
            VALUES ($1, $2, $3, $4, 1)
            ON CONFLICT (outlet_id, item_id) DO UPDATE SET
              is_active = $4,
              version   = outlet_item_overrides.version + 1
            "#,
        )
        .bind(outlet_id)
        .bind(*item_id)
        .bind(user.tenant_id)
        .bind(req.is_active)
        .execute(&mut *tx)
        .await?;
    }
    let ver = bump_single_outlet_catalog_cursor(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
    Ok(Json(serde_json::json!({ "ok": true, "updated": req.item_ids.len(), "catalog_version": ver })))
}

pub async fn bulk_push_catalog(
    State(state): State<AppState>,
    user: TenantUser,
    Json(req): Json<BulkPushCatalogRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let target_outlets: Vec<Uuid> = match req.outlet_ids.as_deref() {
        Some(list) if !list.is_empty() => {
            sqlx::query_scalar("SELECT id FROM outlets WHERE tenant_id = $1 AND id = ANY($2)")
                .bind(user.tenant_id)
                .bind(list)
                .fetch_all(&mut *tx)
                .await?
        }
        _ => {
            sqlx::query_scalar("SELECT id FROM outlets WHERE tenant_id = $1")
                .bind(user.tenant_id)
                .fetch_all(&mut *tx)
                .await?
        }
    };

    let item_ids: Vec<Uuid> = match req.item_ids.as_deref() {
        Some(list) if !list.is_empty() => {
            sqlx::query_scalar(
                "SELECT id FROM menu_items WHERE tenant_id = $1 AND scope_outlet_id IS NULL AND id = ANY($2)",
            )
            .bind(user.tenant_id)
            .bind(list)
            .fetch_all(&mut *tx)
            .await?
        }
        _ => {
            sqlx::query_scalar(
                "SELECT id FROM menu_items WHERE tenant_id = $1 AND scope_outlet_id IS NULL AND is_active = TRUE",
            )
            .bind(user.tenant_id)
            .fetch_all(&mut *tx)
            .await?
        }
    };

    for oid in &target_outlets {
        for item_id in &item_ids {
            sqlx::query(
                r#"
                INSERT INTO outlet_item_overrides (outlet_id, item_id, tenant_id, is_active, is_available, version)
                VALUES ($1, $2, $3, TRUE, TRUE, 1)
                ON CONFLICT (outlet_id, item_id) DO UPDATE SET
                  is_active = TRUE,
                  version   = outlet_item_overrides.version + 1
                "#,
            )
            .bind(*oid)
            .bind(*item_id)
            .bind(user.tenant_id)
            .execute(&mut *tx)
            .await?;
        }
    }

    let notified = bump_tenant_catalog_cursors(&mut tx, user.tenant_id, Some(&target_outlets)).await?;
    tx.commit().await?;
    for oid in &notified {
        state.notify_outlet(*oid, "CATALOG_UPDATED");
    }
    Ok(Json(serde_json::json!({
        "pushed_outlets": notified.len(),
        "pushed_items": item_ids.len(),
    })))
}

/// Device-authenticated live 86 (Out-of-Stock) toggle pushed from a Master Station.
pub async fn device_set_item_availability(
    State(state): State<AppState>,
    headers: HeaderMap,
    device: StationAuth,
    Json(req): Json<DeviceItemAvailabilityRequest>,
) -> AppResult<Json<serde_json::Value>> {
    let now: DateTime<Utc> = Utc::now();
    verify_station_pop(&headers, device.station_id, &device.pubkey_b64, now.timestamp())?;
    device.require_active()?;

    let mut tx = begin_admin_tx(&state.db).await?;
    let belongs: Option<(Uuid,)> = sqlx::query_as(
        "SELECT id FROM menu_items WHERE id = $1 AND tenant_id = $2",
    )
    .bind(req.item_id)
    .bind(device.tenant_id)
    .fetch_optional(&mut *tx)
    .await?;
    if belongs.is_none() {
        return Err(AppError::not_found("ITEM_NOT_FOUND", "Menu item not found for this outlet"));
    }

    sqlx::query(
        r#"
        INSERT INTO outlet_item_overrides (outlet_id, item_id, tenant_id, is_available, version)
        VALUES ($1, $2, $3, $4, 1)
        ON CONFLICT (outlet_id, item_id) DO UPDATE SET
          is_available = $4,
          version      = outlet_item_overrides.version + 1
        "#,
    )
    .bind(device.outlet_id)
    .bind(req.item_id)
    .bind(device.tenant_id)
    .bind(req.is_available)
    .execute(&mut *tx)
    .await?;

    let ver = bump_single_outlet_catalog_cursor(&mut tx, device.tenant_id, device.outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(device.outlet_id, "CATALOG_UPDATED");
    Ok(Json(serde_json::json!({
        "ok": true,
        "item_id": req.item_id,
        "is_available": req.is_available,
        "catalog_version": ver,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_dietary_types_and_rejects_invalid() {
        assert_eq!(normalize_dietary_type(None).unwrap(), "VEG");
        assert_eq!(normalize_dietary_type(Some("non-veg")).unwrap(), "NON_VEG");
        assert_eq!(normalize_dietary_type(Some("egg")).unwrap(), "EGG");
        assert!(normalize_dietary_type(Some("invalid")).is_err());
    }

    #[test]
    fn validates_modifier_group_selection_bounds() {
        let ok = serde_json::json!([{ "name": "Size", "min_select": 1, "max_select": 1, "options": [] }]);
        assert!(validate_modifiers_json(&ok).is_ok());

        let bad_bounds = serde_json::json!([{ "name": "Size", "min_select": 3, "max_select": 1 }]);
        assert!(validate_modifiers_json(&bad_bounds).is_err());

        let bad_shape = serde_json::json!({ "name": "Size" });
        assert!(validate_modifiers_json(&bad_shape).is_err());
    }
}
