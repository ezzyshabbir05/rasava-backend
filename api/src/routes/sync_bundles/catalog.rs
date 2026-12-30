use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::error::AppResult;

#[derive(Debug, Serialize, FromRow)]
pub struct MenuCategoryDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub name: String,
    pub description: String,
    pub image_url: Option<String>,
    pub default_kitchen_station: Option<String>,
    pub default_gst_rate_bps: Option<i32>,
    pub availability_schedule: Option<serde_json::Value>,
    pub display_order: i16,
    pub is_active: bool,
    pub version: i64,
}

#[derive(Debug, Serialize, FromRow)]
pub struct AddonGroupDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub name: String,
    pub is_required: bool,
    pub max_choices: Option<i16>,
    pub allow_repeat: bool,
    pub is_active: bool,
    pub version: i64,
    #[sqlx(default)]
    pub used_by_count: i64,
}

#[derive(Debug, Serialize, FromRow)]
pub struct AddonOptionDto {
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

#[derive(Debug, Serialize, FromRow)]
pub struct MenuItemAddonGroupLinkDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub menu_item_id: Uuid,
    pub menu_item_variation_id: Option<Uuid>,
    pub addon_group_id: Uuid,
    pub display_order: i16,
}

#[derive(Debug, Serialize, FromRow)]
pub struct MenuItemDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub category_id: Uuid,
    pub category_name: String,
    pub name: String,
    pub short_code: Option<String>,
    pub kot_print_name: Option<String>,
    pub barcode: Option<String>,
    pub mrp_minor: Option<i64>,
    pub description: String,
    pub image_url: Option<String>,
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
    pub is_favorite: bool,
    pub is_discountable: bool,
    pub is_open_price: bool,
    pub is_available: bool,
    pub auto_turn_on_at: Option<DateTime<Utc>>,
    pub direct_inventory_item_id: Option<Uuid>,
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
    pub barcode: Option<String>,
    pub mrp_minor: Option<i64>,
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
pub struct ItemPriceOverrideDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub menu_item_id: Uuid,
    pub menu_item_variation_id: Option<Uuid>,
    pub section_id: Option<Uuid>,
    pub channel_code: Option<String>,
    pub price_minor: i64,
}

#[derive(Debug, Serialize)]
pub struct CatalogBundle {
    pub categories: Vec<MenuCategoryDto>,
    pub addon_groups: Vec<AddonGroupDto>,
    pub addon_options: Vec<AddonOptionDto>,
    pub menu_item_addon_groups: Vec<MenuItemAddonGroupLinkDto>,
    pub items: Vec<MenuItemDto>,
    pub menu_item_variations: Vec<ItemVariationDto>,
    pub price_overrides: Vec<ItemPriceOverrideDto>,
}

async fn auto_restore_availability_tx(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
) -> AppResult<u64> {
    let r1 = sqlx::query(
        "UPDATE menu_items SET is_available = TRUE, auto_turn_on_at = NULL, version = version + 1 WHERE outlet_id = $1 AND is_available = FALSE AND auto_turn_on_at IS NOT NULL AND auto_turn_on_at <= now()",
    )
    .bind(outlet_id)
    .execute(&mut **tx)
    .await?
    .rows_affected();

    let r2 = sqlx::query(
        "UPDATE menu_item_variations SET is_available = TRUE, auto_turn_on_at = NULL, version = version + 1 WHERE outlet_id = $1 AND is_available = FALSE AND auto_turn_on_at IS NOT NULL AND auto_turn_on_at <= now()",
    )
    .bind(outlet_id)
    .execute(&mut **tx)
    .await?
    .rows_affected();

    let r3 = sqlx::query(
        "UPDATE addon_options SET is_available = TRUE, auto_turn_on_at = NULL, version = version + 1 WHERE outlet_id = $1 AND is_available = FALSE AND auto_turn_on_at IS NOT NULL AND auto_turn_on_at <= now()",
    )
    .bind(outlet_id)
    .execute(&mut **tx)
    .await?
    .rows_affected();

    let total = r1 + r2 + r3;
    if total > 0 {
        sqlx::query(
            "UPDATE outlet_sync_cursors SET catalog_version = catalog_version + 1 WHERE outlet_id = $1",
        )
        .bind(outlet_id)
        .execute(&mut **tx)
        .await?;
    }
    Ok(total)
}

pub async fn load_catalog_bundle(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
) -> AppResult<CatalogBundle> {
    let _ = auto_restore_availability_tx(tx, outlet_id).await?;

    let categories = sqlx::query_as::<_, MenuCategoryDto>(
        r#"
        SELECT id, outlet_id, name, description, image_url, default_kitchen_station, default_gst_rate_bps, availability_schedule, display_order, is_active, version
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
        SELECT
          ag.id, ag.outlet_id, ag.name, ag.is_required, ag.max_choices, ag.allow_repeat,
          ag.is_active, ag.version,
          (SELECT COUNT(DISTINCT l.menu_item_id)::bigint FROM menu_item_addon_groups l WHERE l.addon_group_id = ag.id) AS used_by_count
        FROM addon_groups ag
        WHERE ag.tenant_id = $1 AND ag.outlet_id = $2
        ORDER BY ag.name ASC
        "#,
    )
    .bind(tenant_id)
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let addon_options = sqlx::query_as::<_, AddonOptionDto>(
        r#"
        SELECT id, outlet_id, addon_group_id, name, dietary_type, price_minor, is_default,
               is_available, auto_turn_on_at, is_active, display_order, version
        FROM addon_options
        WHERE tenant_id = $1 AND outlet_id = $2
        ORDER BY display_order ASC, name ASC
        "#,
    )
    .bind(tenant_id)
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let menu_item_addon_groups = sqlx::query_as::<_, MenuItemAddonGroupLinkDto>(
        r#"
        SELECT id, outlet_id, menu_item_id, menu_item_variation_id, addon_group_id, display_order
        FROM menu_item_addon_groups
        WHERE tenant_id = $1 AND outlet_id = $2
        ORDER BY display_order ASC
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
          mi.kot_print_name, mi.barcode, mi.mrp_minor,
          mi.description, mi.image_url, mi.item_kind, mi.dietary_type, mi.tags,
          mi.order_types, mi.prep_time_minutes, mi.allow_decimals, mi.unit_label, mi.base_price_minor,
          mi.packing_charge_minor, mi.packing_charge_mode, mi.gst_rate_bps, mi.is_tax_inclusive,
          mi.hsn_sac_code, mi.kitchen_station, mi.availability_schedule, mi.has_variations,
          mi.is_favorite, mi.is_discountable, mi.is_open_price, mi.is_available, mi.auto_turn_on_at,
          mi.direct_inventory_item_id, mi.display_order, mi.is_active, mi.version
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
          id, outlet_id, menu_item_id, name, short_code, barcode, mrp_minor, price_minor,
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

    let price_overrides = sqlx::query_as::<_, ItemPriceOverrideDto>(
        "SELECT id, outlet_id, menu_item_id, menu_item_variation_id, section_id, channel_code, price_minor FROM menu_item_price_overrides WHERE outlet_id = $1",
    )
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    Ok(CatalogBundle {
        categories,
        addon_groups,
        addon_options,
        menu_item_addon_groups,
        items,
        menu_item_variations,
        price_overrides,
    })
}
