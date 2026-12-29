use std::collections::HashSet;

use axum::extract::{Path, State};
use axum::Json;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::auth::TenantUser;
use crate::db::begin_tenant_tx;
use crate::domain::new_id;
use crate::error::{AppError, AppResult};
use crate::services::catalog_helpers::normalize_dietary_type;
use crate::services::outlet_defaults::ensure_outlet_defaults;
use crate::state::AppState;

// =====================================================================
// DTOs (Inline Dish / Variation-Owned Add-on Groups)
// =====================================================================

#[derive(Debug, Serialize, FromRow)]
pub struct AddonGroupDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub menu_item_id: Uuid,
    pub menu_item_variation_id: Option<Uuid>,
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
pub struct UpsertInlineAddonGroupInput {
    pub id: Option<Uuid>,
    pub name: String,
    pub min_select: Option<i16>,
    pub max_select: Option<i16>,
    pub allow_multiple_per_option: Option<bool>,
    pub max_quantity_per_option: Option<i16>,
    pub display_order: Option<i16>,
    pub is_active: Option<bool>,
    #[serde(default)]
    pub items: Vec<UpsertAddonItemInput>,
}

#[derive(Debug, Deserialize)]
pub struct SetAvailabilityRequest {
    pub is_available: bool,
    pub auto_turn_on_at: Option<DateTime<Utc>>,
}

/// Validates a single inline add-on group and returns normalized `(name, min_select, max_select, allow_multi, max_qty)`.
pub fn validate_addon_group_invariants(
    group: &UpsertInlineAddonGroupInput,
) -> AppResult<(String, i16, i16, bool, i16)> {
    let name = group.name.trim().to_string();
    if name.len() < 2 || name.len() > 80 {
        return Err(AppError::bad_request(
            "INVALID_NAME",
            "Add-on group name must be 2–80 characters.",
        ));
    }
    let is_group_active = group.is_active.unwrap_or(true);
    let min_select = group.min_select.unwrap_or(0).max(0);
    let max_select = match group.max_select {
        Some(0) => 0,
        Some(v) => v.max(min_select),
        None => min_select.max(1),
    };
    let allow_multi = group.allow_multiple_per_option.unwrap_or(false);
    let max_qty = if allow_multi {
        group.max_quantity_per_option.unwrap_or(2).clamp(1, 20)
    } else {
        1
    };

    let mut seen_names = HashSet::<String>::new();
    let mut active_count = 0_i16;
    let mut active_available_count = 0_i16;
    let mut default_count = 0_i16;

    for it in &group.items {
        let iname = it.name.trim();
        if iname.is_empty() {
            continue;
        }
        if it.price_minor < 0 {
            return Err(AppError::bad_request(
                "INVALID_PRICE",
                format!("Add-on option '{iname}' cannot have a negative price."),
            ));
        }
        let is_item_active = it.is_active.unwrap_or(true);
        if is_item_active {
            let key = iname.to_ascii_lowercase();
            if !seen_names.insert(key) {
                return Err(AppError::bad_request(
                    "DUPLICATE_ADDON_OPTION",
                    format!("Add-on group '{name}' has duplicate option '{iname}'."),
                ));
            }
            active_count += 1;
            if it.is_available.unwrap_or(true) {
                active_available_count += 1;
            }
            if it.is_default.unwrap_or(false) {
                default_count += 1;
            }
        }
    }

    if is_group_active {
        if max_select > 0 && default_count > max_select {
            return Err(AppError::bad_request(
                "TOO_MANY_DEFAULTS",
                format!(
                    "Add-on group '{name}' has {default_count} default option(s), which exceeds max select ({max_select})."
                ),
            ));
        }
        if min_select > 0 && active_count == 0 {
            return Err(AppError::bad_request(
                "EMPTY_REQUIRED_ADDON_GROUP",
                format!(
                    "Required add-on group '{name}' must have at least {min_select} active option(s)."
                ),
            ));
        }
        if min_select > 0 && !allow_multi && min_select > active_count {
            return Err(AppError::bad_request(
                "MIN_EXCEEDS_OPTIONS",
                format!(
                    "Add-on group '{name}' requires at least {min_select} selection(s), but only {active_count} active option(s) exist."
                ),
            ));
        }
        if min_select > 0 && !allow_multi && active_available_count < min_select {
            return Err(AppError::bad_request(
                "MIN_EXCEEDS_AVAILABLE",
                format!(
                    "Add-on group '{name}' requires {min_select} option(s), but only {active_available_count} option(s) are currently in stock."
                ),
            ));
        }
    }

    Ok((name, min_select, max_select, allow_multi, max_qty))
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
                WHERE id = $1 AND addon_group_id = $10 AND outlet_id = $11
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
            .bind(outlet_id)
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

/// Replaces inline add-on groups owned strictly by either a dish (`variation_id = None`)
/// or a specific variant (`variation_id = Some(vid)`), preserving stable IDs on update.
pub async fn sync_inline_addon_groups_tx(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
    menu_item_id: Uuid,
    variation_id: Option<Uuid>,
    groups: &[UpsertInlineAddonGroupInput],
) -> AppResult<()> {
    let mut keep_group_ids = Vec::<Uuid>::new();

    for (idx, g) in groups.iter().enumerate() {
        let (name, min_select, max_select, allow_multi, max_qty) = validate_addon_group_invariants(g)?;
        let order = g.display_order.unwrap_or((idx + 1) as i16);
        let is_active = g.is_active.unwrap_or(true);

        let resolved_gid = if let Some(eid) = g.id {
            let res = sqlx::query(
                r#"
                UPDATE addon_groups SET
                  name = $2,
                  min_select = $3,
                  max_select = $4,
                  allow_multiple_per_option = $5,
                  max_quantity_per_option = $6,
                  display_order = $7,
                  is_active = $8,
                  version = version + 1
                WHERE id = $1
                  AND outlet_id = $9
                  AND menu_item_id = $10
                  AND menu_item_variation_id IS NOT DISTINCT FROM $11
                "#,
            )
            .bind(eid)
            .bind(&name)
            .bind(min_select)
            .bind(max_select)
            .bind(allow_multi)
            .bind(max_qty)
            .bind(order)
            .bind(is_active)
            .bind(outlet_id)
            .bind(menu_item_id)
            .bind(variation_id)
            .execute(&mut **tx)
            .await?;
            if res.rows_affected() > 0 {
                Some(eid)
            } else {
                None
            }
        } else {
            None
        };

        let gid = match resolved_gid {
            Some(id) => id,
            None => {
                let nid = new_id();
                sqlx::query(
                    r#"
                    INSERT INTO addon_groups
                      (id, tenant_id, outlet_id, menu_item_id, menu_item_variation_id,
                       name, min_select, max_select, allow_multiple_per_option,
                       max_quantity_per_option, display_order, is_active, version)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 1)
                    "#,
                )
                .bind(nid)
                .bind(tenant_id)
                .bind(outlet_id)
                .bind(menu_item_id)
                .bind(variation_id)
                .bind(&name)
                .bind(min_select)
                .bind(max_select)
                .bind(allow_multi)
                .bind(max_qty)
                .bind(order)
                .bind(is_active)
                .execute(&mut **tx)
                .await?;
                nid
            }
        };

        replace_addon_items_tx(tx, tenant_id, outlet_id, gid, &g.items).await?;
        keep_group_ids.push(gid);
    }

    if keep_group_ids.is_empty() {
        sqlx::query(
            "DELETE FROM addon_groups WHERE menu_item_id = $1 AND menu_item_variation_id IS NOT DISTINCT FROM $2",
        )
        .bind(menu_item_id)
        .bind(variation_id)
        .execute(&mut **tx)
        .await?;
    } else {
        sqlx::query(
            "DELETE FROM addon_groups WHERE menu_item_id = $1 AND menu_item_variation_id IS NOT DISTINCT FROM $2 AND NOT (id = ANY($3))",
        )
        .bind(menu_item_id)
        .bind(variation_id)
        .bind(&keep_group_ids)
        .execute(&mut **tx)
        .await?;
    }

    Ok(())
}

// =====================================================================
// Availability (86) Endpoints for Add-on Options & Variations
// =====================================================================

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

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_opt(name: &str, active: bool, available: bool, is_default: bool) -> UpsertAddonItemInput {
        UpsertAddonItemInput {
            id: None,
            name: name.to_string(),
            dietary_type: Some("VEG".to_string()),
            price_minor: 2000,
            is_default: Some(is_default),
            is_available: Some(available),
            auto_turn_on_at: None,
            is_active: Some(active),
            display_order: None,
        }
    }

    #[test]
    fn rejects_defaults_exceeding_max_select() {
        let g = UpsertInlineAddonGroupInput {
            id: None,
            name: "Crust".to_string(),
            min_select: Some(1),
            max_select: Some(1),
            allow_multiple_per_option: Some(false),
            max_quantity_per_option: Some(1),
            display_order: None,
            is_active: Some(true),
            items: vec![
                mk_opt("Thin", true, true, true),
                mk_opt("Pan", true, true, true),
            ],
        };
        assert!(validate_addon_group_invariants(&g).is_err());
    }

    #[test]
    fn rejects_empty_required_and_min_exceeding_available() {
        let empty_req = UpsertInlineAddonGroupInput {
            id: None,
            name: "Base".to_string(),
            min_select: Some(1),
            max_select: Some(1),
            allow_multiple_per_option: Some(false),
            max_quantity_per_option: Some(1),
            display_order: None,
            is_active: Some(true),
            items: vec![],
        };
        assert!(validate_addon_group_invariants(&empty_req).is_err());

        let oos_req = UpsertInlineAddonGroupInput {
            id: None,
            name: "Sauce".to_string(),
            min_select: Some(1),
            max_select: Some(1),
            allow_multiple_per_option: Some(false),
            max_quantity_per_option: Some(1),
            display_order: None,
            is_active: Some(true),
            items: vec![mk_opt("Marinara", true, false, false)],
        };
        assert!(validate_addon_group_invariants(&oos_req).is_err());
    }

    #[test]
    fn rejects_duplicate_active_option_names() {
        let dup = UpsertInlineAddonGroupInput {
            id: None,
            name: "Toppings".to_string(),
            min_select: Some(0),
            max_select: Some(2),
            allow_multiple_per_option: Some(false),
            max_quantity_per_option: Some(1),
            display_order: None,
            is_active: Some(true),
            items: vec![
                mk_opt("Olives", true, true, false),
                mk_opt("olives", true, true, false),
            ],
        };
        assert!(validate_addon_group_invariants(&dup).is_err());
    }
}
