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
use crate::routes::catalog_addons::{
    sync_inline_addon_groups_tx, AddonGroupDto, AddonItemDto, SetAvailabilityRequest,
    UpsertInlineAddonGroupInput,
};
use crate::routes::master_station::verify_station_pop;
use crate::services::catalog_clone::{
    auto_restore_86_tx, clone_outlet_menu_tx, duplicate_item_tx, normalize_dietary_type,
    normalize_order_types_against, normalize_tags_against, normalize_unit_label_against,
    validate_schedule_json,
};
use crate::services::outlet_defaults::ensure_outlet_defaults;
use crate::services::rules::{today_ist, PlatformRulesSnapshot};
use crate::state::AppState;

// =====================================================================
// DTOs
// =====================================================================

#[derive(Debug, Serialize, FromRow)]
pub struct MenuCategoryDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub name: String,
    pub description: String,
    pub image_url: Option<String>,
    pub availability_schedule: Option<serde_json::Value>,
    pub display_order: i16,
    pub is_active: bool,
    pub version: i64,
}

#[derive(Debug, Deserialize)]
pub struct UpsertCategoryRequest {
    pub name: String,
    pub description: Option<String>,
    pub image_url: Option<String>,
    pub availability_schedule: Option<serde_json::Value>,
    pub display_order: Option<i16>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct MenuItemDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub category_id: Uuid,
    pub category_name: String,
    pub name: String,
    pub short_code: Option<String>,
    pub description: String,
    pub image_url: Option<String>,
    pub item_type: String,
    pub item_kind: String,
    pub dietary_type: String,
    pub tags: Vec<String>,
    pub order_types: Vec<String>,
    pub prep_time_minutes: Option<i16>,
    pub allow_decimals: bool,
    pub unit_label: String,
    pub base_price_minor: i64,
    pub packing_charge_minor: i64,
    pub packing_charge_mode: String,
    pub gst_rate_bps: i32,
    pub is_tax_inclusive: Option<bool>,
    pub hsn_sac_code: Option<String>,
    pub kitchen_station: String,
    pub availability_schedule: Option<serde_json::Value>,
    pub has_variations: bool,
    pub has_variation_addons: bool,
    pub is_favorite: bool,
    pub is_discountable: bool,
    pub is_open_price: bool,
    pub is_available: bool,
    pub auto_turn_on_at: Option<DateTime<Utc>>,
    pub display_order: i16,
    pub is_active: bool,
    pub version: i64,
}

#[derive(Debug, Serialize, FromRow)]
pub struct ItemVariationDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub menu_item_id: Uuid,
    pub name: String,
    pub short_code: Option<String>,
    pub price_minor: i64,
    pub packing_charge_minor: Option<i64>,
    pub gst_rate_bps: Option<i32>,
    pub kitchen_station: Option<String>,
    pub is_default: bool,
    pub is_available: bool,
    pub auto_turn_on_at: Option<DateTime<Utc>>,
    pub is_active: bool,
    pub display_order: i16,
    pub version: i64,
}

#[derive(Debug, Serialize, FromRow)]
pub struct ComboGroupDto {
    pub id: Uuid,
    pub combo_menu_item_id: Uuid,
    pub name: String,
    pub min_select: i16,
    pub max_select: i16,
    pub display_order: i16,
}

#[derive(Debug, Serialize, FromRow)]
pub struct ComboGroupItemDto {
    pub id: Uuid,
    pub combo_group_id: Uuid,
    pub menu_item_id: Uuid,
    pub menu_item_variation_id: Option<Uuid>,
    pub price_delta_minor: i64,
    pub is_default: bool,
    pub display_order: i16,
}

#[derive(Debug, Serialize, FromRow)]
pub struct ItemPriceOverrideDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub menu_item_id: Uuid,
    pub menu_item_variation_id: Option<Uuid>,
    pub section_id: Option<Uuid>,
    pub channel_code: Option<String>,
    pub price_minor: i64,
}

#[derive(Debug, Deserialize)]
pub struct UpsertVariationInput {
    pub id: Option<Uuid>,
    pub name: String,
    pub short_code: Option<String>,
    pub price_minor: i64,
    pub packing_charge_minor: Option<i64>,
    pub gst_rate_bps: Option<i32>,
    pub kitchen_station: Option<String>,
    pub is_default: Option<bool>,
    pub is_available: Option<bool>,
    pub auto_turn_on_at: Option<DateTime<Utc>>,
    pub is_active: Option<bool>,
    pub display_order: Option<i16>,
    pub addon_groups: Option<Vec<UpsertInlineAddonGroupInput>>,
}

#[derive(Debug, Deserialize)]
pub struct UpsertComboItemInput {
    pub menu_item_id: Uuid,
    pub menu_item_variation_id: Option<Uuid>,
    pub price_delta_minor: Option<i64>,
    pub is_default: Option<bool>,
    pub display_order: Option<i16>,
}

#[derive(Debug, Deserialize)]
pub struct UpsertComboGroupInput {
    pub name: String,
    pub min_select: Option<i16>,
    pub max_select: Option<i16>,
    pub display_order: Option<i16>,
    pub items: Vec<UpsertComboItemInput>,
}

#[derive(Debug, Deserialize)]
pub struct UpsertMenuItemRequest {
    pub category_id: Uuid,
    pub name: String,
    pub short_code: Option<String>,
    pub description: Option<String>,
    pub image_url: Option<String>,
    pub item_type: Option<String>,
    pub item_kind: Option<String>,
    pub dietary_type: Option<String>,
    pub tags: Option<Vec<String>>,
    pub order_types: Option<Vec<String>>,
    pub prep_time_minutes: Option<i16>,
    pub allow_decimals: Option<bool>,
    pub unit_label: Option<String>,
    pub base_price_minor: i64,
    pub packing_charge_minor: Option<i64>,
    pub packing_charge_mode: Option<String>,
    pub gst_rate_bps: Option<i32>,
    pub is_tax_inclusive: Option<bool>,
    pub hsn_sac_code: Option<String>,
    pub kitchen_station: Option<String>,
    pub availability_schedule: Option<serde_json::Value>,
    pub has_variations: Option<bool>,
    pub has_variation_addons: Option<bool>,
    pub is_favorite: Option<bool>,
    pub is_discountable: Option<bool>,
    pub is_open_price: Option<bool>,
    pub is_available: Option<bool>,
    pub auto_turn_on_at: Option<DateTime<Utc>>,
    pub display_order: Option<i16>,
    pub is_active: Option<bool>,
    // Normalized nested relations (strictly inline, zero shared libraries)
    pub variations: Option<Vec<UpsertVariationInput>>,
    pub addon_groups: Option<Vec<UpsertInlineAddonGroupInput>>,
    pub menu_item_combo_groups: Option<Vec<UpsertComboGroupInput>>,
    pub price_overrides: Option<Vec<PriceOverrideEntry>>,
}

#[derive(Debug, Deserialize)]
pub struct PriceOverrideEntry {
    pub variation_id: Option<Uuid>,
    /// Optional 0-based index into `variations[]` for atomic save on newly added variations.
    pub variation_index: Option<usize>,
    pub section_id: Option<Uuid>,
    pub channel_code: Option<String>,
    pub price_minor: i64,
}

#[derive(Debug, Deserialize)]
pub struct ReplaceItemPricesRequest {
    pub overrides: Vec<PriceOverrideEntry>,
}

#[derive(Debug, Deserialize)]
pub struct OutletMenuVisibilityRequest {
    pub item_ids: Vec<Uuid>,
    pub is_active: bool,
}

#[derive(Debug, Deserialize)]
pub struct DeviceItemAvailabilityRequest {
    /// 'ITEM' (default) | 'VARIATION' | 'ADDON_ITEM'
    pub target_type: Option<String>,
    /// Legacy alias for item_id
    pub item_id: Option<Uuid>,
    pub target_id: Option<Uuid>,
    pub is_available: bool,
    pub auto_turn_on_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize)]
pub struct CatalogBundle {
    pub categories: Vec<MenuCategoryDto>,
    pub addon_groups: Vec<AddonGroupDto>,
    pub addon_items: Vec<AddonItemDto>,
    pub items: Vec<MenuItemDto>,
    pub menu_item_variations: Vec<ItemVariationDto>,
    pub menu_item_combo_groups: Vec<ComboGroupDto>,
    pub menu_item_combo_options: Vec<ComboGroupItemDto>,
    pub price_overrides: Vec<ItemPriceOverrideDto>,
}

// =====================================================================
// Helpers
// =====================================================================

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

async fn sync_item_relations_tx(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
    item_id: Uuid,
    item_type: &str,
    has_variations: bool,
    has_variation_addons: bool,
    variations: Option<&[UpsertVariationInput]>,
    addon_groups: Option<&[UpsertInlineAddonGroupInput]>,
    menu_item_combo_groups: Option<&[UpsertComboGroupInput]>,
    rules_snap: &PlatformRulesSnapshot,
) -> AppResult<Vec<Option<Uuid>>> {
    let mut resolved_vids_by_idx: Vec<Option<Uuid>> = Vec::new();
    let per_var_addons = has_variations && has_variation_addons;

    // 1. Dish-level inline add-on groups
    if per_var_addons {
        sqlx::query("DELETE FROM addon_groups WHERE menu_item_id = $1 AND menu_item_variation_id IS NULL")
            .bind(item_id)
            .execute(&mut **tx)
            .await?;
    } else {
        if let Some(groups) = addon_groups {
            sync_inline_addon_groups_tx(tx, tenant_id, outlet_id, item_id, None, groups).await?;
        }
        sqlx::query("DELETE FROM addon_groups WHERE menu_item_id = $1 AND menu_item_variation_id IS NOT NULL")
            .bind(item_id)
            .execute(&mut **tx)
            .await?;
    }

    // 2. Variations
    if let Some(vars) = variations {
        if !has_variations {
            sqlx::query("DELETE FROM menu_item_variations WHERE menu_item_id = $1")
                .bind(item_id)
                .execute(&mut **tx)
                .await?;
        } else {
            let mut keep_var_ids = Vec::<Uuid>::new();
            let mut active_var_count = 0usize;
            let mut default_assigned = false;
            for (idx, v) in vars.iter().enumerate() {
                let vname = v.name.trim();
                if vname.is_empty() {
                    resolved_vids_by_idx.push(None);
                    continue;
                }
                if v.price_minor < 0 {
                    return Err(AppError::bad_request("INVALID_PRICE", "Variation price cannot be negative."));
                }
                if let Some(p) = v.packing_charge_minor
                    && p < 0
                {
                    return Err(AppError::bad_request("INVALID_PACKING_CHARGE", "Variation packing charge cannot be negative."));
                }
                let is_active = v.is_active.unwrap_or(true);
                if is_active {
                    active_var_count += 1;
                }
                let is_def = is_active && v.is_default.unwrap_or(false) && !default_assigned;
                if is_def {
                    default_assigned = true;
                }
                let is_avail = v.is_available.unwrap_or(true);
                let turn_on = if is_avail { None } else { v.auto_turn_on_at };
                let ord = v.display_order.unwrap_or((idx + 1) as i16);
                let short_code = v.short_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
                let station = v.kitchen_station.as_deref().map(str::trim).filter(|s| !s.is_empty());
                let packing_charge_minor = v.packing_charge_minor;
                let today = today_ist();
                let var_gst_rate_bps = match v.gst_rate_bps {
                    Some(bps) => {
                        if !rules_snap.is_valid_gst_rate_bps(bps, today) {
                            return Err(AppError::bad_request(
                                "INVALID_GST_RATE",
                                format!("Tax rate {bps} bps does not match any active tax slab."),
                            ));
                        }
                        Some(bps)
                    }
                    None => None,
                };

                let vid = if let Some(eid) = v.id {
                    let res = sqlx::query(
                        r#"
                        UPDATE menu_item_variations SET
                          name = $2, short_code = $3,
                          price_minor = $4, packing_charge_minor = $5, gst_rate_bps = $6,
                          kitchen_station = $7, is_default = $8, is_available = $9,
                          auto_turn_on_at = $10, is_active = $11, display_order = $12, version = version + 1
                        WHERE id = $1 AND menu_item_id = $13
                        "#,
                    )
                    .bind(eid)
                    .bind(vname)
                    .bind(short_code)
                    .bind(v.price_minor)
                    .bind(packing_charge_minor)
                    .bind(var_gst_rate_bps)
                    .bind(station)
                    .bind(is_def)
                    .bind(is_avail)
                    .bind(turn_on)
                    .bind(is_active)
                    .bind(ord)
                    .bind(item_id)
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

                let resolved_vid = match vid {
                    Some(id) => id,
                    None => {
                        let nid = new_id();
                        sqlx::query(
                            r#"
                            INSERT INTO menu_item_variations
                              (id, tenant_id, outlet_id, menu_item_id, name, short_code,
                               price_minor, packing_charge_minor, gst_rate_bps, kitchen_station,
                               is_default, is_available, auto_turn_on_at, is_active, display_order, version)
                            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 1)
                            "#,
                        )
                        .bind(nid)
                        .bind(tenant_id)
                        .bind(outlet_id)
                        .bind(item_id)
                        .bind(vname)
                        .bind(short_code)
                        .bind(v.price_minor)
                        .bind(packing_charge_minor)
                        .bind(var_gst_rate_bps)
                        .bind(station)
                        .bind(is_def)
                        .bind(is_avail)
                        .bind(turn_on)
                        .bind(is_active)
                        .bind(ord)
                        .execute(&mut **tx)
                        .await?;
                        nid
                    }
                };
                keep_var_ids.push(resolved_vid);
                resolved_vids_by_idx.push(Some(resolved_vid));

                if per_var_addons && let Some(ref ags) = v.addon_groups {
                    sync_inline_addon_groups_tx(
                        tx,
                        tenant_id,
                        outlet_id,
                        item_id,
                        Some(resolved_vid),
                        ags,
                    )
                    .await?;
                }
            }

            if active_var_count == 0 {
                return Err(AppError::bad_request(
                    "NO_ACTIVE_VARIATIONS",
                    "Add at least one active variation when variations are enabled.",
                ));
            }

            sqlx::query("DELETE FROM menu_item_variations WHERE menu_item_id = $1 AND NOT (id = ANY($2))")
                .bind(item_id)
                .bind(&keep_var_ids)
                .execute(&mut **tx)
                .await?;
            if !default_assigned {
                let first_active: Option<Uuid> = sqlx::query_scalar(
                    "SELECT id FROM menu_item_variations WHERE menu_item_id = $1 AND is_active = TRUE ORDER BY display_order ASC LIMIT 1",
                )
                .bind(item_id)
                .fetch_optional(&mut **tx)
                .await?;
                if let Some(fid) = first_active {
                    sqlx::query("UPDATE menu_item_variations SET is_default = TRUE WHERE id = $1")
                        .bind(fid)
                        .execute(&mut **tx)
                        .await?;
                }
            }
        }
    } else if has_variations {
        let active_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*)::bigint FROM menu_item_variations WHERE menu_item_id = $1 AND is_active = TRUE",
        )
        .bind(item_id)
        .fetch_one(&mut **tx)
        .await?;
        if active_count == 0 {
            return Err(AppError::bad_request(
                "NO_ACTIVE_VARIATIONS",
                "Add at least one active variation when variations are enabled.",
            ));
        }
    }

    // 3. Combo groups & choices (with strict referential validation)
    if let Some(cgs) = menu_item_combo_groups {
        sqlx::query("DELETE FROM menu_item_combo_groups WHERE combo_menu_item_id = $1")
            .bind(item_id)
            .execute(&mut **tx)
            .await?;
        if item_type == "COMBO" {
            for (idx, cg) in cgs.iter().enumerate() {
                let cname = cg.name.trim();
                if cname.is_empty() {
                    continue;
                }
                let min_s = cg.min_select.unwrap_or(1).max(0);
                let max_s = match cg.max_select {
                    Some(0) => 0,
                    Some(v) => v.max(min_s),
                    None => min_s.max(1),
                };
                if min_s > 0 && cg.items.is_empty() {
                    return Err(AppError::bad_request(
                        "EMPTY_COMBO_GROUP",
                        format!("Required combo group '{cname}' must include at least one component dish."),
                    ));
                }
                if min_s > 0 && cg.items.len() < (min_s as usize) {
                    return Err(AppError::bad_request(
                        "COMBO_MIN_EXCEEDS_OPTIONS",
                        format!("Combo group '{cname}' requires {min_s} selection(s), but only {} option(s) are configured.", cg.items.len()),
                    ));
                }
                let cg_id = new_id();
                sqlx::query(
                    "INSERT INTO menu_item_combo_groups (id, tenant_id, outlet_id, combo_menu_item_id, name, min_select, max_select, display_order) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
                )
                .bind(cg_id)
                .bind(tenant_id)
                .bind(outlet_id)
                .bind(item_id)
                .bind(cname)
                .bind(min_s)
                .bind(max_s)
                .bind(cg.display_order.unwrap_or((idx + 1) as i16))
                .execute(&mut **tx)
                .await?;

                for (iidx, ci) in cg.items.iter().enumerate() {
                    if ci.menu_item_id == item_id {
                        return Err(AppError::bad_request(
                            "COMBO_SELF_REFERENCE",
                            format!("Combo group '{cname}' cannot reference the combo dish itself."),
                        ));
                    }
                    let comp_active: Option<bool> = sqlx::query_scalar(
                        "SELECT is_active FROM menu_items WHERE id = $1 AND outlet_id = $2",
                    )
                    .bind(ci.menu_item_id)
                    .bind(outlet_id)
                    .fetch_optional(&mut **tx)
                    .await?;
                    match comp_active {
                        Some(true) => {}
                        Some(false) => {
                            return Err(AppError::bad_request(
                                "COMBO_COMPONENT_INACTIVE",
                                format!("Combo group '{cname}' references an inactive dish."),
                            ));
                        }
                        None => {
                            return Err(AppError::bad_request(
                                "INVALID_COMBO_COMPONENT",
                                format!("Combo group '{cname}' references a dish outside this outlet."),
                            ));
                        }
                    }
                    if let Some(vid) = ci.menu_item_variation_id {
                        let valid_var: bool = sqlx::query_scalar(
                            "SELECT EXISTS(SELECT 1 FROM menu_item_variations WHERE id = $1 AND menu_item_id = $2 AND outlet_id = $3 AND is_active = TRUE)",
                        )
                        .bind(vid)
                        .bind(ci.menu_item_id)
                        .bind(outlet_id)
                        .fetch_one(&mut **tx)
                        .await?;
                        if !valid_var {
                            return Err(AppError::bad_request(
                                "INVALID_COMBO_VARIATION",
                                format!("Combo group '{cname}' references a variation that does not belong to the chosen dish."),
                            ));
                        }
                    }
                    sqlx::query(
                        "INSERT INTO menu_item_combo_options (id, tenant_id, outlet_id, combo_group_id, menu_item_id, menu_item_variation_id, price_delta_minor, is_default, display_order) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
                    )
                    .bind(new_id())
                    .bind(tenant_id)
                    .bind(outlet_id)
                    .bind(cg_id)
                    .bind(ci.menu_item_id)
                    .bind(ci.menu_item_variation_id)
                    .bind(ci.price_delta_minor.unwrap_or(0).max(0))
                    .bind(ci.is_default.unwrap_or(false))
                    .bind(ci.display_order.unwrap_or((iidx + 1) as i16))
                    .execute(&mut **tx)
                    .await?;
                }
            }
        }
    }

    Ok(resolved_vids_by_idx)
}

async fn replace_item_price_overrides_tx(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
    item_id: Uuid,
    overrides: &[PriceOverrideEntry],
    resolved_vids_by_idx: &[Option<Uuid>],
) -> AppResult<()> {
    sqlx::query("DELETE FROM menu_item_price_overrides WHERE outlet_id = $1 AND menu_item_id = $2")
        .bind(outlet_id)
        .bind(item_id)
        .execute(&mut **tx)
        .await?;

    for entry in overrides {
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
        let variation_id = if let Some(vidx) = entry.variation_index {
            match resolved_vids_by_idx.get(vidx).copied().flatten() {
                Some(vid) => Some(vid),
                None => {
                    return Err(AppError::bad_request(
                        "INVALID_VARIATION_INDEX",
                        format!("Price override references invalid variation index {vidx}."),
                    ));
                }
            }
        } else {
            entry.variation_id
        };
        sqlx::query(
            "INSERT INTO menu_item_price_overrides (id, tenant_id, outlet_id, menu_item_id, menu_item_variation_id, section_id, channel_code, price_minor) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(new_id())
        .bind(tenant_id)
        .bind(outlet_id)
        .bind(item_id)
        .bind(variation_id)
        .bind(entry.section_id)
        .bind(ch)
        .bind(entry.price_minor)
        .execute(&mut **tx)
        .await?;
    }

    Ok(())
}

pub async fn load_catalog_bundle(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
) -> AppResult<CatalogBundle> {
    let _ = auto_restore_86_tx(tx, outlet_id).await?;

    let categories = sqlx::query_as::<_, MenuCategoryDto>(
        r#"
        SELECT id, outlet_id, name, description, image_url, availability_schedule, display_order, is_active, version
        FROM menu_categories
        WHERE tenant_id = $1 AND outlet_id = $2
        ORDER BY display_order ASC, name ASC
        "#,
    )
    .bind(tenant_id)
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let addon_groups = sqlx::query_as::<_, AddonGroupDto>(
        r#"
        SELECT id, outlet_id, menu_item_id, menu_item_variation_id, name, min_select, max_select,
               allow_multiple_per_option, max_quantity_per_option, display_order, is_active, version
        FROM addon_groups
        WHERE tenant_id = $1 AND outlet_id = $2
        ORDER BY display_order ASC, name ASC
        "#,
    )
    .bind(tenant_id)
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let addon_items = sqlx::query_as::<_, AddonItemDto>(
        r#"
        SELECT id, outlet_id, addon_group_id, name, dietary_type, price_minor, is_default, is_available, auto_turn_on_at, is_active, display_order, version
        FROM addon_items
        WHERE tenant_id = $1 AND outlet_id = $2
        ORDER BY display_order ASC, name ASC
        "#,
    )
    .bind(tenant_id)
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let items = sqlx::query_as::<_, MenuItemDto>(
        r#"
        SELECT
          mi.id, mi.outlet_id, mi.category_id, mc.name AS category_name, mi.name, mi.short_code,
          mi.description, mi.image_url, mi.item_type, mi.item_kind, mi.dietary_type, mi.tags,
          mi.order_types, mi.prep_time_minutes, mi.allow_decimals, mi.unit_label, mi.base_price_minor,
          mi.packing_charge_minor, mi.packing_charge_mode, mi.gst_rate_bps, mi.is_tax_inclusive,
          mi.hsn_sac_code, mi.kitchen_station, mi.availability_schedule, mi.has_variations,
          mi.has_variation_addons, mi.is_favorite, mi.is_discountable, mi.is_open_price, mi.is_available, mi.auto_turn_on_at,
          mi.display_order, mi.is_active, mi.version
        FROM menu_items mi
        JOIN menu_categories mc ON mc.id = mi.category_id
        WHERE mi.tenant_id = $1 AND mi.outlet_id = $2
        ORDER BY mc.display_order ASC, mi.display_order ASC, mi.name ASC
        "#,
    )
    .bind(tenant_id)
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let menu_item_variations = sqlx::query_as::<_, ItemVariationDto>(
        r#"
        SELECT
          id, outlet_id, menu_item_id, name, short_code, price_minor,
          packing_charge_minor, gst_rate_bps, kitchen_station, is_default, is_available,
          auto_turn_on_at, is_active, display_order, version
        FROM menu_item_variations
        WHERE tenant_id = $1 AND outlet_id = $2
        ORDER BY display_order ASC, name ASC
        "#,
    )
    .bind(tenant_id)
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let menu_item_combo_groups = sqlx::query_as::<_, ComboGroupDto>(
        r#"
        SELECT cg.id, cg.combo_menu_item_id, cg.name, cg.min_select, cg.max_select, cg.display_order
        FROM menu_item_combo_groups cg
        JOIN menu_items mi ON mi.id = cg.combo_menu_item_id
        WHERE mi.tenant_id = $1 AND mi.outlet_id = $2
        ORDER BY cg.display_order ASC
        "#,
    )
    .bind(tenant_id)
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let menu_item_combo_options = sqlx::query_as::<_, ComboGroupItemDto>(
        r#"
        SELECT cgi.id, cgi.combo_group_id, cgi.menu_item_id, cgi.menu_item_variation_id, cgi.price_delta_minor, cgi.is_default, cgi.display_order
        FROM menu_item_combo_options cgi
        JOIN menu_item_combo_groups cg ON cg.id = cgi.combo_group_id
        JOIN menu_items mi ON mi.id = cg.combo_menu_item_id
        WHERE mi.tenant_id = $1 AND mi.outlet_id = $2
        ORDER BY cgi.display_order ASC
        "#,
    )
    .bind(tenant_id)
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let price_overrides = sqlx::query_as::<_, ItemPriceOverrideDto>(
        "SELECT id, outlet_id, menu_item_id, menu_item_variation_id, section_id, channel_code, price_minor FROM menu_item_price_overrides WHERE outlet_id = $1",
    )
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    Ok(CatalogBundle {
        categories,
        addon_groups,
        addon_items,
        items,
        menu_item_variations,
        menu_item_combo_groups,
        menu_item_combo_options,
        price_overrides,
    })
}

// =====================================================================
// Outlet Menu Bundle & Copy From Another Outlet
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

pub async fn copy_menu_from_outlet(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path((target_outlet_id, source_outlet_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<serde_json::Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let (copied_items, copied_prices) =
        clone_outlet_menu_tx(&mut tx, user.tenant_id, source_outlet_id, target_outlet_id).await?;
    let ver = bump_outlet_catalog(&mut tx, user.tenant_id, target_outlet_id).await?;
    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(target_outlet_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        "MENU_CLONE_FROM_OUTLET",
        "outlet",
        Some(target_outlet_id),
        serde_json::json!({ "source_outlet_id": source_outlet_id, "copied_items": copied_items }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(target_outlet_id, "CATALOG_UPDATED");
    Ok(Json(serde_json::json!({
        "copied_items": copied_items,
        "copied_price_overrides": copied_prices,
        "catalog_version": ver,
    })))
}

// =====================================================================
// Category Endpoints (outlet-scoped)
// =====================================================================

pub async fn create_category(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<UpsertCategoryRequest>,
) -> AppResult<(StatusCode, Json<MenuCategoryDto>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let name = req.name.trim();
    if name.len() < 2 || name.len() > 80 {
        return Err(AppError::bad_request("INVALID_NAME", "Category name must be 2–80 characters."));
    }
    validate_schedule_json(req.availability_schedule.as_ref())?;
    let id = new_id();
    let img = req.image_url.as_deref().map(str::trim).filter(|s| !s.is_empty());

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let dto = sqlx::query_as::<_, MenuCategoryDto>(
        r#"
        INSERT INTO menu_categories (id, tenant_id, outlet_id, name, description, image_url, availability_schedule, display_order, is_active, version)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 1)
        RETURNING id, outlet_id, name, description, image_url, availability_schedule, display_order, is_active, version
        "#,
    )
    .bind(id)
    .bind(user.tenant_id)
    .bind(outlet_id)
    .bind(name)
    .bind(req.description.as_deref().unwrap_or("").trim())
    .bind(img)
    .bind(&req.availability_schedule)
    .bind(req.display_order.unwrap_or(1).max(0))
    .bind(req.is_active.unwrap_or(true))
    .fetch_one(&mut *tx)
    .await?;

    let _ = bump_outlet_catalog(&mut tx, user.tenant_id, outlet_id).await?;
    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(outlet_id),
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
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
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
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let name = req.name.trim();
    if name.len() < 2 || name.len() > 80 {
        return Err(AppError::bad_request("INVALID_NAME", "Category name must be 2–80 characters."));
    }
    validate_schedule_json(req.availability_schedule.as_ref())?;
    let img = req.image_url.as_deref().map(str::trim).filter(|s| !s.is_empty());

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let dto = sqlx::query_as::<_, MenuCategoryDto>(
        r#"
        UPDATE menu_categories SET
          name          = $2,
          description   = COALESCE($3, description),
          image_url     = $4,
          availability_schedule = $5,
          display_order = COALESCE($6, display_order),
          is_active     = COALESCE($7, is_active),
          version       = version + 1
        WHERE id = $1
        RETURNING id, outlet_id, name, description, image_url, availability_schedule, display_order, is_active, version
        "#,
    )
    .bind(cat_id)
    .bind(name)
    .bind(req.description.as_deref().map(str::trim))
    .bind(img)
    .bind(&req.availability_schedule)
    .bind(req.display_order)
    .bind(req.is_active)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("CATEGORY_NOT_FOUND", "Category not found"))?;

    let _ = bump_outlet_catalog(&mut tx, user.tenant_id, dto.outlet_id).await?;
    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(dto.outlet_id),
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
    state.notify_outlet(dto.outlet_id, "CATALOG_UPDATED");
    Ok(Json(dto))
}

pub async fn delete_category(
    State(state): State<AppState>,
    user: TenantUser,
    Path(cat_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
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
    let outlet_id: Option<Uuid> = sqlx::query_scalar(
        "DELETE FROM menu_categories WHERE id = $1 RETURNING outlet_id",
    )
    .bind(cat_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(outlet_id) = outlet_id else {
        return Err(AppError::not_found("CATEGORY_NOT_FOUND", "Category not found"));
    };
    let _ = bump_outlet_catalog(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
    Ok(StatusCode::NO_CONTENT)
}

// =====================================================================
// Item Endpoints (outlet-scoped)
// =====================================================================

async fn fetch_item_dto(tx: &mut Transaction<'_, Postgres>, item_id: Uuid) -> AppResult<MenuItemDto> {
    let dto = sqlx::query_as::<_, MenuItemDto>(
        r#"
        SELECT
          mi.id, mi.outlet_id, mi.category_id, mc.name AS category_name, mi.name, mi.short_code,
          mi.description, mi.image_url, mi.item_type, mi.item_kind, mi.dietary_type, mi.tags,
          mi.order_types, mi.prep_time_minutes, mi.allow_decimals, mi.unit_label, mi.base_price_minor,
          mi.packing_charge_minor, mi.packing_charge_mode, mi.gst_rate_bps, mi.is_tax_inclusive,
          mi.hsn_sac_code, mi.kitchen_station, mi.availability_schedule, mi.has_variations,
          mi.has_variation_addons, mi.is_favorite, mi.is_discountable, mi.is_open_price, mi.is_available, mi.auto_turn_on_at,
          mi.display_order, mi.is_active, mi.version
        FROM menu_items mi
        JOIN menu_categories mc ON mc.id = mi.category_id
        WHERE mi.id = $1
        "#,
    )
    .bind(item_id)
    .fetch_one(&mut **tx)
    .await?;
    Ok(dto)
}

pub async fn create_item(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<UpsertMenuItemRequest>,
) -> AppResult<(StatusCode, Json<MenuItemDto>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let name = req.name.trim();
    if name.len() < 2 || name.len() > 120 {
        return Err(AppError::bad_request("INVALID_NAME", "Item name must be 2–120 characters."));
    }
    if req.base_price_minor < 0 {
        return Err(AppError::bad_request("INVALID_PRICE", "Price cannot be negative."));
    }
    let rules_snap = state.rules.read().await.clone();
    let dietary = normalize_dietary_type(req.dietary_type.as_deref())?;
    let tags = normalize_tags_against(req.tags.as_deref(), &rules_snap.allowed_tags())?;
    let unit_label = normalize_unit_label_against(req.unit_label.as_deref(), &rules_snap.allowed_units())?;
    validate_schedule_json(req.availability_schedule.as_ref())?;

    let item_type = match req.item_type.as_deref().unwrap_or("SINGLE").trim().to_ascii_uppercase().as_str() {
        "COMBO" => "COMBO",
        "SINGLE" => "SINGLE",
        _ => return Err(AppError::bad_request("INVALID_ITEM_TYPE", "item_type must be SINGLE or COMBO.")),
    };
    let item_kind = match req.item_kind.as_deref().unwrap_or("PREPARED").trim().to_ascii_uppercase().as_str() {
        "PACKAGED" => "PACKAGED",
        "PREPARED" => "PREPARED",
        _ => return Err(AppError::bad_request("INVALID_ITEM_KIND", "item_kind must be PREPARED or PACKAGED.")),
    };
    let cc_mode = match req.packing_charge_mode.as_deref().unwrap_or("PER_ITEM").trim().to_ascii_uppercase().as_str() {
        "FLAT" => "FLAT",
        "PER_ITEM" => "PER_ITEM",
        _ => return Err(AppError::bad_request("INVALID_MODE", "packing_charge_mode must be PER_ITEM or FLAT.")),
    };
    let has_variations = req.has_variations.unwrap_or(false);
    let has_variation_addons = has_variations && req.has_variation_addons.unwrap_or(false);
    if has_variations && req.variations.as_deref().is_none_or(|v| v.iter().all(|x| x.name.trim().is_empty() || !x.is_active.unwrap_or(true))) {
        return Err(AppError::bad_request(
            "NO_ACTIVE_VARIATIONS",
            "Add at least one active variation when variations are enabled.",
        ));
    }
    let gst_rate_bps = req.gst_rate_bps.unwrap_or(500);
    if !rules_snap.is_valid_gst_rate_bps(gst_rate_bps, today_ist()) {
        return Err(AppError::bad_request(
            "INVALID_GST_RATE",
            format!("Tax rate {gst_rate_bps} bps does not match any active tax slab."),
        ));
    }
    let is_avail = req.is_available.unwrap_or(true);
    let turn_on = if is_avail { None } else { req.auto_turn_on_at };
    let id = new_id();

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let tenant_channels: Vec<String> = sqlx::query_scalar(
        "SELECT upper(code) FROM order_channels WHERE tenant_id = $1 AND is_active = TRUE ORDER BY display_order",
    )
    .bind(user.tenant_id)
    .fetch_all(&mut *tx)
    .await?;
    let order_types = normalize_order_types_against(req.order_types.as_deref(), &tenant_channels)?;
    sqlx::query(
        r#"
        INSERT INTO menu_items
          (id, tenant_id, outlet_id, category_id, name, short_code, description, image_url,
           item_type, item_kind, dietary_type, tags, order_types, prep_time_minutes,
           allow_decimals, unit_label, base_price_minor, packing_charge_minor, packing_charge_mode,
           gst_rate_bps, is_tax_inclusive, hsn_sac_code, kitchen_station, availability_schedule,
           has_variations, has_variation_addons, is_favorite, is_discountable, is_open_price,
           is_available, auto_turn_on_at, display_order, is_active, version)
        VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8,
           $9, $10, $11, $12, $13, $14,
           $15, $16, $17, $18, $19,
           $20, $21, $22, $23, $24,
           $25, $26, $27, $28, $29,
           $30, $31, $32, $33, 1)
        "#,
    )
    .bind(id)
    .bind(user.tenant_id)
    .bind(outlet_id)
    .bind(req.category_id)
    .bind(name)
    .bind(req.short_code.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.description.as_deref().unwrap_or("").trim())
    .bind(req.image_url.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(item_type)
    .bind(item_kind)
    .bind(dietary)
    .bind(&tags)
    .bind(&order_types)
    .bind(req.prep_time_minutes.map(|p| p.clamp(0, 240)))
    .bind(req.allow_decimals.unwrap_or(false))
    .bind(unit_label)
    .bind(req.base_price_minor)
    .bind(req.packing_charge_minor.unwrap_or(0).max(0))
    .bind(cc_mode)
    .bind(gst_rate_bps)
    .bind(req.is_tax_inclusive)
    .bind(req.hsn_sac_code.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.kitchen_station.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("KITCHEN"))
    .bind(&req.availability_schedule)
    .bind(has_variations)
    .bind(has_variation_addons)
    .bind(req.is_favorite.unwrap_or(false))
    .bind(req.is_discountable.unwrap_or(true))
    .bind(req.is_open_price.unwrap_or(false))
    .bind(is_avail)
    .bind(turn_on)
    .bind(req.display_order.unwrap_or(1).max(0))
    .bind(req.is_active.unwrap_or(true))
    .execute(&mut *tx)
    .await?;

    let resolved_vids = sync_item_relations_tx(
        &mut tx,
        user.tenant_id,
        outlet_id,
        id,
        item_type,
        has_variations,
        has_variation_addons,
        req.variations.as_deref(),
        req.addon_groups.as_deref(),
        req.menu_item_combo_groups.as_deref(),
        &rules_snap,
    )
    .await?;

    if let Some(ref overrides) = req.price_overrides {
        replace_item_price_overrides_tx(
            &mut tx,
            user.tenant_id,
            outlet_id,
            id,
            overrides,
            &resolved_vids,
        )
        .await?;
    }

    let dto = fetch_item_dto(&mut tx, id).await?;
    let _ = bump_outlet_catalog(&mut tx, user.tenant_id, outlet_id).await?;
    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(outlet_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        "MENU_ITEM_CREATE",
        "menu_item",
        Some(id),
        serde_json::json!({ "name": name }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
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
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let name = req.name.trim();
    if name.len() < 2 || name.len() > 120 {
        return Err(AppError::bad_request("INVALID_NAME", "Item name must be 2–120 characters."));
    }
    if req.base_price_minor < 0 {
        return Err(AppError::bad_request("INVALID_PRICE", "Price cannot be negative."));
    }
    let rules_snap = state.rules.read().await.clone();
    let dietary = normalize_dietary_type(req.dietary_type.as_deref())?;
    let tags = normalize_tags_against(req.tags.as_deref(), &rules_snap.allowed_tags())?;
    let unit_label = normalize_unit_label_against(req.unit_label.as_deref(), &rules_snap.allowed_units())?;
    validate_schedule_json(req.availability_schedule.as_ref())?;

    let item_type = match req.item_type.as_deref().unwrap_or("SINGLE").trim().to_ascii_uppercase().as_str() {
        "COMBO" => "COMBO",
        "SINGLE" => "SINGLE",
        _ => return Err(AppError::bad_request("INVALID_ITEM_TYPE", "item_type must be SINGLE or COMBO.")),
    };
    let item_kind = match req.item_kind.as_deref().unwrap_or("PREPARED").trim().to_ascii_uppercase().as_str() {
        "PACKAGED" => "PACKAGED",
        "PREPARED" => "PREPARED",
        _ => return Err(AppError::bad_request("INVALID_ITEM_KIND", "item_kind must be PREPARED or PACKAGED.")),
    };
    let cc_mode = match req.packing_charge_mode.as_deref().unwrap_or("PER_ITEM").trim().to_ascii_uppercase().as_str() {
        "FLAT" => "FLAT",
        "PER_ITEM" => "PER_ITEM",
        _ => return Err(AppError::bad_request("INVALID_MODE", "packing_charge_mode must be PER_ITEM or FLAT.")),
    };
    let has_variations = req.has_variations.unwrap_or(false);
    let has_variation_addons = has_variations && req.has_variation_addons.unwrap_or(false);
    let gst_rate_bps = match req.gst_rate_bps {
        Some(bps) => {
            if !rules_snap.is_valid_gst_rate_bps(bps, today_ist()) {
                return Err(AppError::bad_request(
                    "INVALID_GST_RATE",
                    format!("Tax rate {bps} bps does not match any active tax slab."),
                ));
            }
            Some(bps)
        }
        None => None,
    };
    let is_avail = req.is_available.unwrap_or(true);
    let turn_on = if is_avail { None } else { req.auto_turn_on_at };

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let tenant_channels: Vec<String> = sqlx::query_scalar(
        "SELECT upper(code) FROM order_channels WHERE tenant_id = $1 AND is_active = TRUE ORDER BY display_order",
    )
    .bind(user.tenant_id)
    .fetch_all(&mut *tx)
    .await?;
    let order_types = normalize_order_types_against(req.order_types.as_deref(), &tenant_channels)?;
    let outlet_id: Option<Uuid> = sqlx::query_scalar(
        r#"
        UPDATE menu_items SET
          category_id            = $2,
          name                   = $3,
          short_code             = $4,
          description            = COALESCE($5, description),
          image_url              = $6,
          item_type              = $7,
          item_kind              = $8,
          dietary_type           = $9,
          tags                   = $10,
          order_types            = $11,
          prep_time_minutes          = $12,
          allow_decimals         = COALESCE($13, allow_decimals),
          unit_label             = $14,
          base_price_minor       = $15,
          packing_charge_minor = COALESCE($16, packing_charge_minor),
          packing_charge_mode  = $17,
          gst_rate_bps           = COALESCE($18, gst_rate_bps),
          is_tax_inclusive = $19,
          hsn_sac_code           = $20,
          kitchen_station        = $21,
          availability_schedule          = $22,
          has_variations         = $23,
          has_variation_addons   = $24,
          is_favorite            = COALESCE($25, is_favorite),
          is_discountable        = COALESCE($26, is_discountable),
          is_open_price          = COALESCE($27, is_open_price),
          is_available           = $28,
          auto_turn_on_at        = $29,
          display_order          = COALESCE($30, display_order),
          is_active              = COALESCE($31, is_active),
          version                = version + 1
        WHERE id = $1
        RETURNING outlet_id
        "#,
    )
    .bind(item_id)
    .bind(req.category_id)
    .bind(name)
    .bind(req.short_code.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.description.as_deref().map(str::trim))
    .bind(req.image_url.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(item_type)
    .bind(item_kind)
    .bind(dietary)
    .bind(&tags)
    .bind(&order_types)
    .bind(req.prep_time_minutes.map(|p| p.clamp(0, 240)))
    .bind(req.allow_decimals)
    .bind(unit_label)
    .bind(req.base_price_minor)
    .bind(req.packing_charge_minor)
    .bind(cc_mode)
    .bind(gst_rate_bps)
    .bind(req.is_tax_inclusive)
    .bind(req.hsn_sac_code.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.kitchen_station.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("KITCHEN"))
    .bind(&req.availability_schedule)
    .bind(has_variations)
    .bind(has_variation_addons)
    .bind(req.is_favorite)
    .bind(req.is_discountable)
    .bind(req.is_open_price)
    .bind(is_avail)
    .bind(turn_on)
    .bind(req.display_order)
    .bind(req.is_active)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(outlet_id) = outlet_id else {
        return Err(AppError::not_found("ITEM_NOT_FOUND", "Menu item not found"));
    };

    let resolved_vids = sync_item_relations_tx(
        &mut tx,
        user.tenant_id,
        outlet_id,
        item_id,
        item_type,
        has_variations,
        has_variation_addons,
        req.variations.as_deref(),
        req.addon_groups.as_deref(),
        req.menu_item_combo_groups.as_deref(),
        &rules_snap,
    )
    .await?;

    if let Some(ref overrides) = req.price_overrides {
        replace_item_price_overrides_tx(
            &mut tx,
            user.tenant_id,
            outlet_id,
            item_id,
            overrides,
            &resolved_vids,
        )
        .await?;
    }

    let dto = fetch_item_dto(&mut tx, item_id).await?;
    let _ = bump_outlet_catalog(&mut tx, user.tenant_id, outlet_id).await?;
    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(outlet_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        "MENU_ITEM_UPDATE",
        "menu_item",
        Some(item_id),
        serde_json::json!({ "name": name }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
    Ok(Json(dto))
}

pub async fn duplicate_item(
    State(state): State<AppState>,
    user: TenantUser,
    Path(item_id): Path<Uuid>,
) -> AppResult<(StatusCode, Json<MenuItemDto>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let (new_item_id, outlet_id) = duplicate_item_tx(&mut tx, user.tenant_id, item_id).await?;
    let dto = fetch_item_dto(&mut tx, new_item_id).await?;
    let _ = bump_outlet_catalog(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
    Ok((StatusCode::CREATED, Json(dto)))
}

pub async fn delete_item(
    State(state): State<AppState>,
    user: TenantUser,
    Path(item_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let outlet_id: Option<Uuid> = sqlx::query_scalar(
        "DELETE FROM menu_items WHERE id = $1 RETURNING outlet_id",
    )
    .bind(item_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(outlet_id) = outlet_id else {
        return Err(AppError::not_found("ITEM_NOT_FOUND", "Menu item not found"));
    };
    let _ = bump_outlet_catalog(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
    Ok(StatusCode::NO_CONTENT)
}

pub async fn set_item_availability(
    State(state): State<AppState>,
    user: TenantUser,
    Path((outlet_id, item_id)): Path<(Uuid, Uuid)>,
    Json(req): Json<SetAvailabilityRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let turn_on = if req.is_available { None } else { req.auto_turn_on_at };
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let res = sqlx::query(
        "UPDATE menu_items SET is_available = $3, auto_turn_on_at = $4, version = version + 1 WHERE id = $1 AND outlet_id = $2",
    )
    .bind(item_id)
    .bind(outlet_id)
    .bind(req.is_available)
    .bind(turn_on)
    .execute(&mut *tx)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::not_found("ITEM_NOT_FOUND", "Menu item not found for this outlet"));
    }
    let ver = bump_outlet_catalog(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
    Ok(Json(serde_json::json!({ "ok": true, "catalog_version": ver })))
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
    let res = sqlx::query(
        "UPDATE menu_items SET is_active = $3, version = version + 1 WHERE outlet_id = $1 AND id = ANY($2)",
    )
    .bind(outlet_id)
    .bind(&req.item_ids)
    .bind(req.is_active)
    .execute(&mut *tx)
    .await?;
    let ver = bump_outlet_catalog(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
    Ok(Json(serde_json::json!({ "ok": true, "updated": res.rows_affected(), "catalog_version": ver })))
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
    replace_item_price_overrides_tx(&mut tx, user.tenant_id, outlet_id, item_id, &req.overrides, &[])
        .await?;

    let ver = bump_outlet_catalog(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
    Ok(Json(serde_json::json!({ "ok": true, "catalog_version": ver })))
}

/// Device-authenticated live 86 toggle (supports items, variations, and add-on items).
pub async fn device_set_item_availability(
    State(state): State<AppState>,
    headers: HeaderMap,
    device: StationAuth,
    Json(req): Json<DeviceItemAvailabilityRequest>,
) -> AppResult<Json<serde_json::Value>> {
    let now = Utc::now();
    verify_station_pop(&headers, device.station_id, &device.pubkey_b64, now.timestamp())?;
    device.require_active()?;

    let target_id = req
        .target_id
        .or(req.item_id)
        .ok_or_else(|| AppError::bad_request("MISSING_TARGET", "target_id is required."))?;
    let target_type = req
        .target_type
        .as_deref()
        .unwrap_or("ITEM")
        .trim()
        .to_ascii_uppercase();
    let turn_on = if req.is_available { None } else { req.auto_turn_on_at };

    let mut tx = begin_admin_tx(&state.db).await?;
    let rows = match target_type.as_str() {
        "VARIATION" => {
            sqlx::query("UPDATE menu_item_variations SET is_available = $3, auto_turn_on_at = $4, version = version + 1 WHERE id = $1 AND outlet_id = $2 AND tenant_id = $5")
                .bind(target_id)
                .bind(device.outlet_id)
                .bind(req.is_available)
                .bind(turn_on)
                .bind(device.tenant_id)
                .execute(&mut *tx)
                .await?
                .rows_affected()
        }
        "ADDON_ITEM" => {
            sqlx::query("UPDATE addon_items SET is_available = $3, auto_turn_on_at = $4, version = version + 1 WHERE id = $1 AND outlet_id = $2 AND tenant_id = $5")
                .bind(target_id)
                .bind(device.outlet_id)
                .bind(req.is_available)
                .bind(turn_on)
                .bind(device.tenant_id)
                .execute(&mut *tx)
                .await?
                .rows_affected()
        }
        _ => {
            sqlx::query("UPDATE menu_items SET is_available = $3, auto_turn_on_at = $4, version = version + 1 WHERE id = $1 AND outlet_id = $2 AND tenant_id = $5")
                .bind(target_id)
                .bind(device.outlet_id)
                .bind(req.is_available)
                .bind(turn_on)
                .bind(device.tenant_id)
                .execute(&mut *tx)
                .await?
                .rows_affected()
        }
    };

    if rows == 0 {
        return Err(AppError::not_found("TARGET_NOT_FOUND", "Catalog target not found for this outlet."));
    }

    let ver = bump_outlet_catalog(&mut tx, device.tenant_id, device.outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(device.outlet_id, "CATALOG_UPDATED");
    Ok(Json(serde_json::json!({
        "ok": true,
        "target_type": target_type,
        "target_id": target_id,
        "is_available": req.is_available,
        "catalog_version": ver,
    })))
}
