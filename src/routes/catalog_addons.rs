use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::auth::TenantUser;
use crate::db::begin_tenant_tx;
use crate::domain::new_id;
use crate::error::{AppError, AppResult};
use crate::services::catalog_clone::normalize_dietary_type;
use crate::services::outlet_defaults::ensure_outlet_defaults;
use crate::state::AppState;

// =====================================================================
// DTOs
// =====================================================================

#[derive(Debug, Serialize, FromRow)]
pub struct VariationGroupDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub name: String,
    pub display_order: i16,
    pub is_active: bool,
    pub version: i64,
}

#[derive(Debug, Serialize, FromRow)]
pub struct VariationGroupOptionDto {
    pub id: Uuid,
    pub variation_template_id: Uuid,
    pub name: String,
    pub display_order: i16,
}

#[derive(Debug, Deserialize)]
pub struct UpsertVariationGroupRequest {
    pub name: String,
    pub display_order: Option<i16>,
    pub is_active: Option<bool>,
    pub options: Vec<String>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct AddonGroupDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub name: String,
    pub min_select: i16,
    pub max_select: i16,
    pub allow_multiple_per_option: bool,
    pub max_quantity_per_option: i16,
    pub display_order: i16,
    pub is_active: bool,
    pub version: i64,
}

#[derive(Debug, Serialize, FromRow)]
pub struct AddonItemDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub addon_group_id: Uuid,
    pub name: String,
    pub dietary_type: String,
    pub price_minor: i64,
    pub is_default: bool,
    pub is_available: bool,
    pub auto_turn_on_at: Option<DateTime<Utc>>,
    pub is_active: bool,
    pub display_order: i16,
    pub version: i64,
}

#[derive(Debug, Deserialize)]
pub struct UpsertAddonItemInput {
    pub id: Option<Uuid>,
    pub name: String,
    pub dietary_type: Option<String>,
    pub price_minor: i64,
    pub is_default: Option<bool>,
    pub is_available: Option<bool>,
    pub auto_turn_on_at: Option<DateTime<Utc>>,
    pub is_active: Option<bool>,
    pub display_order: Option<i16>,
}

#[derive(Debug, Deserialize)]
pub struct UpsertAddonGroupRequest {
    pub name: String,
    pub min_select: Option<i16>,
    pub max_select: Option<i16>,
    pub allow_multiple_per_option: Option<bool>,
    pub max_quantity_per_option: Option<i16>,
    pub display_order: Option<i16>,
    pub is_active: Option<bool>,
    pub items: Option<Vec<UpsertAddonItemInput>>,
}

#[derive(Debug, Deserialize)]
pub struct SetAvailabilityRequest {
    pub is_available: bool,
    pub auto_turn_on_at: Option<DateTime<Utc>>,
}

async fn bump_outlet_catalog(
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

// =====================================================================
// Variation Group Templates (per outlet)
// =====================================================================

pub async fn create_variation_group(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<UpsertVariationGroupRequest>,
) -> AppResult<(StatusCode, Json<VariationGroupDto>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let name = req.name.trim();
    if name.len() < 2 || name.len() > 60 {
        return Err(AppError::bad_request("INVALID_NAME", "Variation group name must be 2–60 characters."));
    }
    let id = new_id();
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let dto = sqlx::query_as::<_, VariationGroupDto>(
        r#"
        INSERT INTO variation_templates (id, tenant_id, outlet_id, name, display_order, is_active, version)
        VALUES ($1, $2, $3, $4, $5, $6, 1)
        RETURNING id, outlet_id, name, display_order, is_active, version
        "#,
    )
    .bind(id)
    .bind(user.tenant_id)
    .bind(outlet_id)
    .bind(name)
    .bind(req.display_order.unwrap_or(1).max(0))
    .bind(req.is_active.unwrap_or(true))
    .fetch_one(&mut *tx)
    .await?;

    for (idx, opt) in req.options.iter().enumerate() {
        let opt_name = opt.trim();
        if opt_name.is_empty() {
            continue;
        }
        sqlx::query(
            "INSERT INTO variation_template_options (id, tenant_id, outlet_id, variation_template_id, name, display_order) VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(new_id())
        .bind(user.tenant_id)
        .bind(outlet_id)
        .bind(id)
        .bind(opt_name)
        .bind((idx + 1) as i16)
        .execute(&mut *tx)
        .await?;
    }

    let _ = bump_outlet_catalog(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
    Ok((StatusCode::CREATED, Json(dto)))
}

pub async fn update_variation_group(
    State(state): State<AppState>,
    user: TenantUser,
    Path(group_id): Path<Uuid>,
    Json(req): Json<UpsertVariationGroupRequest>,
) -> AppResult<Json<VariationGroupDto>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let name = req.name.trim();
    if name.len() < 2 || name.len() > 60 {
        return Err(AppError::bad_request("INVALID_NAME", "Variation group name must be 2–60 characters."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let dto = sqlx::query_as::<_, VariationGroupDto>(
        r#"
        UPDATE variation_templates SET
          name = $2,
          display_order = COALESCE($3, display_order),
          is_active = COALESCE($4, is_active),
          version = version + 1
        WHERE id = $1
        RETURNING id, outlet_id, name, display_order, is_active, version
        "#,
    )
    .bind(group_id)
    .bind(name)
    .bind(req.display_order)
    .bind(req.is_active)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("GROUP_NOT_FOUND", "Variation group not found"))?;

    sqlx::query("DELETE FROM variation_template_options WHERE variation_template_id = $1")
        .bind(group_id)
        .execute(&mut *tx)
        .await?;
    for (idx, opt) in req.options.iter().enumerate() {
        let opt_name = opt.trim();
        if opt_name.is_empty() {
            continue;
        }
        sqlx::query(
            "INSERT INTO variation_template_options (id, tenant_id, outlet_id, variation_template_id, name, display_order) VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(new_id())
        .bind(user.tenant_id)
        .bind(dto.outlet_id)
        .bind(group_id)
        .bind(opt_name)
        .bind((idx + 1) as i16)
        .execute(&mut *tx)
        .await?;
    }

    let _ = bump_outlet_catalog(&mut tx, user.tenant_id, dto.outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(dto.outlet_id, "CATALOG_UPDATED");
    Ok(Json(dto))
}

pub async fn delete_variation_group(
    State(state): State<AppState>,
    user: TenantUser,
    Path(group_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let outlet_id: Option<Uuid> = sqlx::query_scalar(
        "DELETE FROM variation_templates WHERE id = $1 RETURNING outlet_id",
    )
    .bind(group_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(outlet_id) = outlet_id else {
        return Err(AppError::not_found("GROUP_NOT_FOUND", "Variation group not found"));
    };
    let _ = bump_outlet_catalog(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
    Ok(StatusCode::NO_CONTENT)
}

// =====================================================================
// Reusable Add-on Groups & Add-on Items (per outlet)
// =====================================================================

async fn replace_addon_items_tx(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
    group_id: Uuid,
    items: &[UpsertAddonItemInput],
) -> AppResult<()> {
    let mut keep_ids = Vec::<Uuid>::new();
    for (idx, it) in items.iter().enumerate() {
        let name = it.name.trim();
        if name.is_empty() {
            continue;
        }
        if it.price_minor < 0 {
            return Err(AppError::bad_request("INVALID_PRICE", "Add-on price cannot be negative."));
        }
        let dietary = normalize_dietary_type(it.dietary_type.as_deref())?;
        let is_avail = it.is_available.unwrap_or(true);
        let turn_on = if is_avail { None } else { it.auto_turn_on_at };
        let order = it.display_order.unwrap_or((idx + 1) as i16);

        if let Some(existing_id) = it.id {
            let updated = sqlx::query(
                r#"
                UPDATE addon_items SET
                  name = $2, dietary_type = $3, price_minor = $4, is_default = $5,
                  is_available = $6, auto_turn_on_at = $7, is_active = $8,
                  display_order = $9, version = version + 1
                WHERE id = $1 AND addon_group_id = $10
                "#,
            )
            .bind(existing_id)
            .bind(name)
            .bind(dietary)
            .bind(it.price_minor)
            .bind(it.is_default.unwrap_or(false))
            .bind(is_avail)
            .bind(turn_on)
            .bind(it.is_active.unwrap_or(true))
            .bind(order)
            .bind(group_id)
            .execute(&mut **tx)
            .await?;
            if updated.rows_affected() > 0 {
                keep_ids.push(existing_id);
                continue;
            }
        }

        let nid = new_id();
        sqlx::query(
            r#"
            INSERT INTO addon_items
              (id, tenant_id, outlet_id, addon_group_id, name, dietary_type, price_minor, is_default, is_available, auto_turn_on_at, is_active, display_order, version)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 1)
            "#,
        )
        .bind(nid)
        .bind(tenant_id)
        .bind(outlet_id)
        .bind(group_id)
        .bind(name)
        .bind(dietary)
        .bind(it.price_minor)
        .bind(it.is_default.unwrap_or(false))
        .bind(is_avail)
        .bind(turn_on)
        .bind(it.is_active.unwrap_or(true))
        .bind(order)
        .execute(&mut **tx)
        .await?;
        keep_ids.push(nid);
    }

    if keep_ids.is_empty() {
        sqlx::query("DELETE FROM addon_items WHERE addon_group_id = $1")
            .bind(group_id)
            .execute(&mut **tx)
            .await?;
    } else {
        sqlx::query("DELETE FROM addon_items WHERE addon_group_id = $1 AND NOT (id = ANY($2))")
            .bind(group_id)
            .bind(&keep_ids)
            .execute(&mut **tx)
            .await?;
    }
    Ok(())
}

pub async fn create_addon_group(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<UpsertAddonGroupRequest>,
) -> AppResult<(StatusCode, Json<AddonGroupDto>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let name = req.name.trim();
    if name.len() < 2 || name.len() > 80 {
        return Err(AppError::bad_request("INVALID_NAME", "Add-on group name must be 2–80 characters."));
    }
    let min_select = req.min_select.unwrap_or(0).max(0);
    let max_select = match req.max_select {
        Some(0) => 0,
        Some(v) => v.max(min_select),
        None => min_select.max(1),
    };
    let allow_multi = req.allow_multiple_per_option.unwrap_or(false);
    let max_qty = if allow_multi {
        req.max_quantity_per_option.unwrap_or(2).clamp(1, 20)
    } else {
        1
    };

    let id = new_id();
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let dto = sqlx::query_as::<_, AddonGroupDto>(
        r#"
        INSERT INTO addon_groups
          (id, tenant_id, outlet_id, name, min_select, max_select, allow_multiple_per_option, max_quantity_per_option, display_order, is_active, version)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1)
        RETURNING id, outlet_id, name, min_select, max_select, allow_multiple_per_option, max_quantity_per_option, display_order, is_active, version
        "#,
    )
    .bind(id)
    .bind(user.tenant_id)
    .bind(outlet_id)
    .bind(name)
    .bind(min_select)
    .bind(max_select)
    .bind(allow_multi)
    .bind(max_qty)
    .bind(req.display_order.unwrap_or(1).max(0))
    .bind(req.is_active.unwrap_or(true))
    .fetch_one(&mut *tx)
    .await?;

    if let Some(ref items) = req.items {
        replace_addon_items_tx(&mut tx, user.tenant_id, outlet_id, id, items).await?;
    }

    let _ = bump_outlet_catalog(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
    Ok((StatusCode::CREATED, Json(dto)))
}

pub async fn update_addon_group(
    State(state): State<AppState>,
    user: TenantUser,
    Path(group_id): Path<Uuid>,
    Json(req): Json<UpsertAddonGroupRequest>,
) -> AppResult<Json<AddonGroupDto>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let name = req.name.trim();
    if name.len() < 2 || name.len() > 80 {
        return Err(AppError::bad_request("INVALID_NAME", "Add-on group name must be 2–80 characters."));
    }
    let min_select = req.min_select.unwrap_or(0).max(0);
    let max_select = match req.max_select {
        Some(0) => 0,
        Some(v) => v.max(min_select),
        None => min_select.max(1),
    };
    let allow_multi = req.allow_multiple_per_option.unwrap_or(false);
    let max_qty = if allow_multi {
        req.max_quantity_per_option.unwrap_or(2).clamp(1, 20)
    } else {
        1
    };

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let dto = sqlx::query_as::<_, AddonGroupDto>(
        r#"
        UPDATE addon_groups SET
          name = $2,
          min_select = $3,
          max_select = $4,
          allow_multiple_per_option = $5,
          max_quantity_per_option = $6,
          display_order = COALESCE($7, display_order),
          is_active = COALESCE($8, is_active),
          version = version + 1
        WHERE id = $1
        RETURNING id, outlet_id, name, min_select, max_select, allow_multiple_per_option, max_quantity_per_option, display_order, is_active, version
        "#,
    )
    .bind(group_id)
    .bind(name)
    .bind(min_select)
    .bind(max_select)
    .bind(allow_multi)
    .bind(max_qty)
    .bind(req.display_order)
    .bind(req.is_active)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("GROUP_NOT_FOUND", "Add-on group not found"))?;

    if let Some(ref items) = req.items {
        replace_addon_items_tx(&mut tx, user.tenant_id, dto.outlet_id, group_id, items).await?;
    }

    let _ = bump_outlet_catalog(&mut tx, user.tenant_id, dto.outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(dto.outlet_id, "CATALOG_UPDATED");
    Ok(Json(dto))
}

pub async fn delete_addon_group(
    State(state): State<AppState>,
    user: TenantUser,
    Path(group_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let outlet_id: Option<Uuid> = sqlx::query_scalar(
        "DELETE FROM addon_groups WHERE id = $1 RETURNING outlet_id",
    )
    .bind(group_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(outlet_id) = outlet_id else {
        return Err(AppError::not_found("GROUP_NOT_FOUND", "Add-on group not found"));
    };
    let _ = bump_outlet_catalog(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
    Ok(StatusCode::NO_CONTENT)
}

pub async fn set_addon_item_availability(
    State(state): State<AppState>,
    user: TenantUser,
    Path((outlet_id, addon_id)): Path<(Uuid, Uuid)>,
    Json(req): Json<SetAvailabilityRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let turn_on = if req.is_available { None } else { req.auto_turn_on_at };
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let res = sqlx::query(
        "UPDATE addon_items SET is_available = $3, auto_turn_on_at = $4, version = version + 1 WHERE id = $1 AND outlet_id = $2",
    )
    .bind(addon_id)
    .bind(outlet_id)
    .bind(req.is_available)
    .bind(turn_on)
    .execute(&mut *tx)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::not_found("ADDON_NOT_FOUND", "Add-on item not found."));
    }
    let ver = bump_outlet_catalog(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
    Ok(Json(serde_json::json!({ "ok": true, "catalog_version": ver })))
}

pub async fn set_variation_availability(
    State(state): State<AppState>,
    user: TenantUser,
    Path((outlet_id, variation_id)): Path<(Uuid, Uuid)>,
    Json(req): Json<SetAvailabilityRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let turn_on = if req.is_available { None } else { req.auto_turn_on_at };
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let res = sqlx::query(
        "UPDATE menu_item_variations SET is_available = $3, auto_turn_on_at = $4, version = version + 1 WHERE id = $1 AND outlet_id = $2",
    )
    .bind(variation_id)
    .bind(outlet_id)
    .bind(req.is_available)
    .bind(turn_on)
    .execute(&mut *tx)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::not_found("VARIATION_NOT_FOUND", "Variation not found."));
    }
    let ver = bump_outlet_catalog(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
    Ok(Json(serde_json::json!({ "ok": true, "catalog_version": ver })))
}
