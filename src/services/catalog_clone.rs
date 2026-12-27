use std::collections::HashMap;

use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::domain::new_id;
use crate::error::{AppError, AppResult};

pub const ALLOWED_TAGS: &[&str] = &[
    "JAIN",
    "VEGAN",
    "SPICY",
    "MILD",
    "GLUTEN_FREE",
    "BESTSELLER",
    "CHEF_SPECIAL",
    "NEW",
    "CONTAINS_NUTS",
    "DAIRY",
];

pub const ALLOWED_ORDER_TYPES: &[&str] = &["DINE_IN", "TAKEAWAY", "DELIVERY"];
pub const ALLOWED_UNIT_LABELS: &[&str] = &["pcs", "plate", "kg", "g", "l", "ml", "portion", "box"];

pub fn normalize_dietary_type(raw: Option<&str>) -> AppResult<&'static str> {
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

pub fn normalize_tags(raw: Option<&[String]>) -> AppResult<Vec<String>> {
    let mut out = Vec::new();
    if let Some(list) = raw {
        for tag in list {
            let norm = tag.trim().to_ascii_uppercase();
            if norm.is_empty() {
                continue;
            }
            if !ALLOWED_TAGS.contains(&norm.as_str()) {
                return Err(AppError::bad_request(
                    "INVALID_TAG",
                    format!("Unsupported dietary/menu tag '{norm}'."),
                ));
            }
            if !out.contains(&norm) {
                out.push(norm);
            }
        }
    }
    Ok(out)
}

pub fn normalize_order_types(raw: Option<&[String]>) -> AppResult<Vec<String>> {
    let Some(list) = raw else {
        return Ok(ALLOWED_ORDER_TYPES.iter().map(|s| s.to_string()).collect());
    };
    let mut out = Vec::new();
    for ch in list {
        let norm = ch.trim().to_ascii_uppercase();
        if !ALLOWED_ORDER_TYPES.contains(&norm.as_str()) {
            return Err(AppError::bad_request(
                "INVALID_ORDER_TYPE",
                format!("Unsupported order type '{norm}'."),
            ));
        }
        if !out.contains(&norm) {
            out.push(norm);
        }
    }
    if out.is_empty() {
        return Err(AppError::bad_request(
            "ORDER_TYPE_REQUIRED",
            "Enable at least one order type (DINE_IN, TAKEAWAY, or DELIVERY).",
        ));
    }
    Ok(out)
}

pub fn normalize_unit_label(raw: Option<&str>) -> AppResult<&'static str> {
    let norm = raw.unwrap_or("pcs").trim().to_ascii_lowercase();
    ALLOWED_UNIT_LABELS
        .iter()
        .copied()
        .find(|u| *u == norm)
        .ok_or_else(|| AppError::bad_request("INVALID_UNIT", format!("Unsupported unit label '{norm}'.")))
}

pub fn validate_schedule_json(val: Option<&serde_json::Value>) -> AppResult<()> {
    let Some(v) = val else { return Ok(()) };
    if v.is_null() {
        return Ok(());
    }
    let Some(obj) = v.as_object() else {
        return Err(AppError::bad_request("INVALID_SCHEDULE", "availability_schedule must be an object."));
    };
    let Some(windows) = obj.get("windows").and_then(|w| w.as_array()) else {
        return Ok(());
    };
    for win in windows {
        let days = win
            .get("days")
            .and_then(|d| d.as_array())
            .ok_or_else(|| AppError::bad_request("INVALID_SCHEDULE", "Each schedule window must include days (1–7)."))?;
        if days.is_empty() {
            return Err(AppError::bad_request("INVALID_SCHEDULE", "Select at least one day per schedule window."));
        }
        for d in days {
            let n = d.as_i64().unwrap_or(0);
            if !(1..=7).contains(&n) {
                return Err(AppError::bad_request("INVALID_SCHEDULE", "Schedule days must be integers 1 (Mon) through 7 (Sun)."));
            }
        }
        let start = win.get("start").and_then(|s| s.as_str()).unwrap_or("");
        let end = win.get("end").and_then(|s| s.as_str()).unwrap_or("");
        if !is_valid_hhmm(start) || !is_valid_hhmm(end) {
            return Err(AppError::bad_request("INVALID_SCHEDULE", "Schedule start/end times must be HH:MM (24-hour)."));
        }
        if start == end {
            return Err(AppError::bad_request("INVALID_SCHEDULE", "Schedule start and end times cannot be identical."));
        }
    }
    Ok(())
}

pub fn is_valid_hhmm(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() != 5 || bytes[2] != b':' {
        return false;
    }
    let Ok(h) = s[0..2].parse::<u8>() else { return false };
    let Ok(m) = s[3..5].parse::<u8>() else { return false };
    h < 24 && m < 60
}

/// Automatically restores any 86'd items, variations, or add-on items whose
/// `auto_turn_on_at` timestamp has passed. Returns number of restored rows.
pub async fn auto_restore_86_tx(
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
        "UPDATE addon_items SET is_available = TRUE, auto_turn_on_at = NULL, version = version + 1 WHERE outlet_id = $1 AND is_available = FALSE AND auto_turn_on_at IS NOT NULL AND auto_turn_on_at <= now()",
    )
    .bind(outlet_id)
    .execute(&mut **tx)
    .await?
    .rows_affected();

    Ok(r1 + r2 + r3)
}

/// Pure one-shot deep copy of one outlet's entire normalized Petpooja-style menu into another
/// outlet (categories + hierarchy + schedules, variation templates, add-on groups/items,
/// items, variations, variation-wise add-on mappings, combos, and channel-only prices).
/// Zero ongoing linkage between outlets after cloning.
pub async fn clone_outlet_menu_tx(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    source_outlet_id: Uuid,
    target_outlet_id: Uuid,
) -> AppResult<(i64, i64)> {
    if source_outlet_id == target_outlet_id {
        return Err(AppError::bad_request("INVALID_CLONE_SOURCE", "Source and target outlets must be different."));
    }

    // 1. Categories (insert first without parent_id, then wire parent_id)
    #[derive(FromRow)]
    struct CatRow {
        id: Uuid,
        parent_id: Option<Uuid>,
        name: String,
        description: String,
        image_url: Option<String>,
        availability_schedule: Option<serde_json::Value>,
        display_order: i16,
        is_active: bool,
    }
    let cats = sqlx::query_as::<_, CatRow>(
        "SELECT id, parent_id, name, description, image_url, availability_schedule, display_order, is_active FROM menu_categories WHERE tenant_id = $1 AND outlet_id = $2 ORDER BY display_order ASC, name ASC",
    )
    .bind(tenant_id)
    .bind(source_outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let mut cat_map = HashMap::<Uuid, Uuid>::new();
    for c in &cats {
        let nid = new_id();
        sqlx::query(
            r#"
            INSERT INTO menu_categories (id, tenant_id, outlet_id, parent_id, name, description, image_url, availability_schedule, display_order, is_active, version)
            VALUES ($1, $2, $3, NULL, $4, $5, $6, $7, $8, $9, 1)
            "#,
        )
        .bind(nid)
        .bind(tenant_id)
        .bind(target_outlet_id)
        .bind(&c.name)
        .bind(&c.description)
        .bind(&c.image_url)
        .bind(&c.availability_schedule)
        .bind(c.display_order)
        .bind(c.is_active)
        .execute(&mut **tx)
        .await?;
        cat_map.insert(c.id, nid);
    }
    for c in &cats {
        if let (Some(old_parent), Some(&new_id_val)) = (c.parent_id, cat_map.get(&c.id))
            && let Some(&new_parent) = cat_map.get(&old_parent)
        {
            sqlx::query("UPDATE menu_categories SET parent_id = $2 WHERE id = $1")
                .bind(new_id_val)
                .bind(new_parent)
                .execute(&mut **tx)
                .await?;
        }
    }

    // 2. Variation group templates
    #[derive(FromRow)]
    struct VarGrpRow {
        id: Uuid,
        name: String,
        display_order: i16,
        is_active: bool,
    }
    let var_groups = sqlx::query_as::<_, VarGrpRow>(
        "SELECT id, name, display_order, is_active FROM variation_templates WHERE tenant_id = $1 AND outlet_id = $2 ORDER BY display_order ASC",
    )
    .bind(tenant_id)
    .bind(source_outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let mut var_group_map = HashMap::<Uuid, Uuid>::new();
    for vg in var_groups {
        let nid = new_id();
        sqlx::query(
            "INSERT INTO variation_templates (id, tenant_id, outlet_id, name, display_order, is_active, version) VALUES ($1, $2, $3, $4, $5, $6, 1)",
        )
        .bind(nid)
        .bind(tenant_id)
        .bind(target_outlet_id)
        .bind(&vg.name)
        .bind(vg.display_order)
        .bind(vg.is_active)
        .execute(&mut **tx)
        .await?;
        let opts: Vec<(String, i16)> = sqlx::query_as(
            "SELECT name, display_order FROM variation_template_options WHERE variation_template_id = $1 ORDER BY display_order ASC",
        )
        .bind(vg.id)
        .fetch_all(&mut **tx)
        .await?;
        for (opt_name, opt_order) in opts {
            sqlx::query(
                "INSERT INTO variation_template_options (id, tenant_id, outlet_id, variation_template_id, name, display_order) VALUES ($1, $2, $3, $4, $5, $6)",
            )
            .bind(new_id())
            .bind(tenant_id)
            .bind(target_outlet_id)
            .bind(nid)
            .bind(&opt_name)
            .bind(opt_order)
            .execute(&mut **tx)
            .await?;
        }
        var_group_map.insert(vg.id, nid);
    }

    // 3. Add-on groups & add-on items
    #[derive(FromRow)]
    struct AddonGrpRow {
        id: Uuid,
        name: String,
        min_select: i16,
        max_select: i16,
        allow_multiple_per_option: bool,
        max_quantity_per_option: i16,
        display_order: i16,
        is_active: bool,
    }
    let addon_groups = sqlx::query_as::<_, AddonGrpRow>(
        "SELECT id, name, min_select, max_select, allow_multiple_per_option, max_quantity_per_option, display_order, is_active FROM addon_groups WHERE tenant_id = $1 AND outlet_id = $2 ORDER BY display_order ASC",
    )
    .bind(tenant_id)
    .bind(source_outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let mut addon_group_map = HashMap::<Uuid, Uuid>::new();
    for ag in addon_groups {
        let nid = new_id();
        sqlx::query(
            r#"
            INSERT INTO addon_groups
              (id, tenant_id, outlet_id, name, min_select, max_select, allow_multiple_per_option, max_quantity_per_option, display_order, is_active, version)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1)
            "#,
        )
        .bind(nid)
        .bind(tenant_id)
        .bind(target_outlet_id)
        .bind(&ag.name)
        .bind(ag.min_select)
        .bind(ag.max_select)
        .bind(ag.allow_multiple_per_option)
        .bind(ag.max_quantity_per_option)
        .bind(ag.display_order)
        .bind(ag.is_active)
        .execute(&mut **tx)
        .await?;

        #[derive(FromRow)]
        struct AddonItemRow {
            name: String,
            dietary_type: String,
            price_minor: i64,
            is_default: bool,
            is_available: bool,
            is_active: bool,
            display_order: i16,
        }
        let ais = sqlx::query_as::<_, AddonItemRow>(
            "SELECT name, dietary_type, price_minor, is_default, is_available, is_active, display_order FROM addon_items WHERE addon_group_id = $1 ORDER BY display_order ASC",
        )
        .bind(ag.id)
        .fetch_all(&mut **tx)
        .await?;
        for ai in ais {
            sqlx::query(
                r#"
                INSERT INTO addon_items (id, tenant_id, outlet_id, addon_group_id, name, dietary_type, price_minor, is_default, is_available, is_active, display_order, version)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 1)
                "#,
            )
            .bind(new_id())
            .bind(tenant_id)
            .bind(target_outlet_id)
            .bind(nid)
            .bind(&ai.name)
            .bind(&ai.dietary_type)
            .bind(ai.price_minor)
            .bind(ai.is_default)
            .bind(ai.is_available)
            .bind(ai.is_active)
            .bind(ai.display_order)
            .execute(&mut **tx)
            .await?;
        }
        addon_group_map.insert(ag.id, nid);
    }

    // 4. Items (copy scalar fields first, then variations, links, combos, and channel prices)
    #[derive(FromRow)]
    struct ItemRow {
        id: Uuid,
        category_id: Uuid,
        name: String,
        short_code: Option<String>,
        description: String,
        image_url: Option<String>,
        item_type: String,
        item_kind: String,
        dietary_type: String,
        tags: Vec<String>,
        order_types: Vec<String>,
        prep_time_minutes: Option<i16>,
        allow_decimals: bool,
        unit_label: String,
        base_price_minor: i64,
        packing_charge_minor: i64,
        packing_charge_mode: String,
        tax_group_id: Option<Uuid>,
        is_tax_inclusive: Option<bool>,
        hsn_sac_code: Option<String>,
        kitchen_station: String,
        availability_schedule: Option<serde_json::Value>,
        external_code: Option<String>,
        has_variations: bool,
        is_favorite: bool,
        is_discountable: bool,
        is_open_price: bool,
        is_available: bool,
        display_order: i16,
        is_active: bool,
    }
    let items = sqlx::query_as::<_, ItemRow>(
        r#"
        SELECT
          id, category_id, name, short_code, description, image_url, item_type, item_kind,
          dietary_type, tags, order_types, prep_time_minutes, allow_decimals, unit_label,
          base_price_minor, packing_charge_minor, packing_charge_mode, tax_group_id,
          is_tax_inclusive, hsn_sac_code, kitchen_station, availability_schedule, external_code,
          has_variations, is_favorite, is_discountable, is_open_price, is_available, display_order, is_active
        FROM menu_items
        WHERE tenant_id = $1 AND outlet_id = $2
        ORDER BY display_order ASC, name ASC
        "#,
    )
    .bind(tenant_id)
    .bind(source_outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let mut item_map = HashMap::<Uuid, Uuid>::new();
    let mut var_map = HashMap::<Uuid, Uuid>::new();

    for it in &items {
        let Some(&new_cat_id) = cat_map.get(&it.category_id) else { continue };
        let nid = new_id();
        sqlx::query(
            r#"
            INSERT INTO menu_items
              (id, tenant_id, outlet_id, category_id, name, short_code, description, image_url,
               item_type, item_kind, dietary_type, tags, order_types, prep_time_minutes,
               allow_decimals, unit_label, base_price_minor, packing_charge_minor, packing_charge_mode,
               tax_group_id, is_tax_inclusive, hsn_sac_code, kitchen_station, availability_schedule,
               external_code, has_variations, is_favorite, is_discountable, is_open_price,
               is_available, display_order, is_active, version)
            VALUES
              ($1, $2, $3, $4, $5, $6, $7, $8,
               $9, $10, $11, $12, $13, $14,
               $15, $16, $17, $18, $19,
               $20, $21, $22, $23, $24,
               $25, $26, $27, $28, $29,
               $30, $31, $32, 1)
            "#,
        )
        .bind(nid)
        .bind(tenant_id)
        .bind(target_outlet_id)
        .bind(new_cat_id)
        .bind(&it.name)
        .bind(&it.short_code)
        .bind(&it.description)
        .bind(&it.image_url)
        .bind(&it.item_type)
        .bind(&it.item_kind)
        .bind(&it.dietary_type)
        .bind(&it.tags)
        .bind(&it.order_types)
        .bind(it.prep_time_minutes)
        .bind(it.allow_decimals)
        .bind(&it.unit_label)
        .bind(it.base_price_minor)
        .bind(it.packing_charge_minor)
        .bind(&it.packing_charge_mode)
        .bind(it.tax_group_id)
        .bind(it.is_tax_inclusive)
        .bind(&it.hsn_sac_code)
        .bind(&it.kitchen_station)
        .bind(&it.availability_schedule)
        .bind(&it.external_code)
        .bind(it.has_variations)
        .bind(it.is_favorite)
        .bind(it.is_discountable)
        .bind(it.is_open_price)
        .bind(it.is_available)
        .bind(it.display_order)
        .bind(it.is_active)
        .execute(&mut **tx)
        .await?;
        item_map.insert(it.id, nid);

        // Item-level add-on group links
        let item_ags: Vec<(Uuid, i16)> = sqlx::query_as(
            "SELECT addon_group_id, display_order FROM menu_item_addon_groups WHERE menu_item_id = $1 ORDER BY display_order ASC",
        )
        .bind(it.id)
        .fetch_all(&mut **tx)
        .await?;
        for (old_ag, ord) in item_ags {
            if let Some(&new_ag) = addon_group_map.get(&old_ag) {
                sqlx::query(
                    "INSERT INTO menu_item_addon_groups (menu_item_id, addon_group_id, tenant_id, outlet_id, display_order) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
                )
                .bind(nid)
                .bind(new_ag)
                .bind(tenant_id)
                .bind(target_outlet_id)
                .bind(ord)
                .execute(&mut **tx)
                .await?;
            }
        }

        // Item variations + variation-level add-on links
        #[derive(FromRow)]
        struct VarRow {
            id: Uuid,
            variation_template_id: Option<Uuid>,
            name: String,
            short_code: Option<String>,
            sku: Option<String>,
            price_minor: i64,
            packing_charge_minor: i64,
            tax_group_id: Option<Uuid>,
            kitchen_station: Option<String>,
            is_default: bool,
            is_available: bool,
            is_active: bool,
            display_order: i16,
        }
        let vars = sqlx::query_as::<_, VarRow>(
            "SELECT id, variation_template_id, name, short_code, sku, price_minor, packing_charge_minor, tax_group_id, kitchen_station, is_default, is_available, is_active, display_order FROM menu_item_variations WHERE menu_item_id = $1 ORDER BY display_order ASC",
        )
        .bind(it.id)
        .fetch_all(&mut **tx)
        .await?;
        for v in vars {
            let new_vid = new_id();
            let mapped_vg = v.variation_template_id.and_then(|g| var_group_map.get(&g).copied());
            sqlx::query(
                r#"
                INSERT INTO menu_item_variations
                  (id, tenant_id, outlet_id, menu_item_id, variation_template_id, name, short_code, sku,
                   price_minor, packing_charge_minor, tax_group_id, kitchen_station, is_default,
                   is_available, is_active, display_order, version)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 1)
                "#,
            )
            .bind(new_vid)
            .bind(tenant_id)
            .bind(target_outlet_id)
            .bind(nid)
            .bind(mapped_vg)
            .bind(&v.name)
            .bind(&v.short_code)
            .bind(&v.sku)
            .bind(v.price_minor)
            .bind(v.packing_charge_minor)
            .bind(v.tax_group_id)
            .bind(&v.kitchen_station)
            .bind(v.is_default)
            .bind(v.is_available)
            .bind(v.is_active)
            .bind(v.display_order)
            .execute(&mut **tx)
            .await?;
            var_map.insert(v.id, new_vid);

            let vags: Vec<(Uuid, i16)> = sqlx::query_as(
                "SELECT addon_group_id, display_order FROM menu_item_variation_addon_groups WHERE menu_item_variation_id = $1 ORDER BY display_order ASC",
            )
            .bind(v.id)
            .fetch_all(&mut **tx)
            .await?;
            for (old_ag, ord) in vags {
                if let Some(&new_ag) = addon_group_map.get(&old_ag) {
                    sqlx::query(
                        "INSERT INTO menu_item_variation_addon_groups (menu_item_variation_id, addon_group_id, tenant_id, outlet_id, display_order) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
                    )
                    .bind(new_vid)
                    .bind(new_ag)
                    .bind(tenant_id)
                    .bind(target_outlet_id)
                    .bind(ord)
                    .execute(&mut **tx)
                    .await?;
                }
            }
        }
    }

    // 5. Combo groups & choices (now that all items & variations exist in target outlet)
    for it in &items {
        if it.item_type != "COMBO" {
            continue;
        }
        let Some(&new_combo_id) = item_map.get(&it.id) else { continue };
        let cgs: Vec<(Uuid, String, i16, i16, i16)> = sqlx::query_as(
            "SELECT id, name, min_select, max_select, display_order FROM menu_item_combo_groups WHERE combo_menu_item_id = $1 ORDER BY display_order ASC",
        )
        .bind(it.id)
        .fetch_all(&mut **tx)
        .await?;
        for (old_cg, name, min_s, max_s, ord) in cgs {
            let new_cg = new_id();
            sqlx::query(
                "INSERT INTO menu_item_combo_groups (id, tenant_id, outlet_id, combo_menu_item_id, name, min_select, max_select, display_order) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
            )
            .bind(new_cg)
            .bind(tenant_id)
            .bind(target_outlet_id)
            .bind(new_combo_id)
            .bind(&name)
            .bind(min_s)
            .bind(max_s)
            .bind(ord)
            .execute(&mut **tx)
            .await?;
            let cgis: Vec<(Uuid, Option<Uuid>, i64, bool, i16)> = sqlx::query_as(
                "SELECT menu_item_id, menu_item_variation_id, price_delta_minor, is_default, display_order FROM menu_item_combo_options WHERE combo_group_id = $1 ORDER BY display_order ASC",
            )
            .bind(old_cg)
            .fetch_all(&mut **tx)
            .await?;
            for (old_item, old_var, delta, is_def, i_ord) in cgis {
                let Some(&mapped_item) = item_map.get(&old_item) else { continue };
                let mapped_var = old_var.and_then(|ov| var_map.get(&ov).copied());
                sqlx::query(
                    "INSERT INTO menu_item_combo_options (id, tenant_id, outlet_id, combo_group_id, menu_item_id, menu_item_variation_id, price_delta_minor, is_default, display_order) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
                )
                .bind(new_id())
                .bind(tenant_id)
                .bind(target_outlet_id)
                .bind(new_cg)
                .bind(mapped_item)
                .bind(mapped_var)
                .bind(delta)
                .bind(is_def)
                .bind(i_ord)
                .execute(&mut **tx)
                .await?;
            }
        }
    }

    // 6. Channel-only price overrides (section-specific prices require matching floorplan)
    let prices: Vec<(Uuid, Option<Uuid>, String, i64)> = sqlx::query_as(
        "SELECT menu_item_id, menu_item_variation_id, channel_code, price_minor FROM menu_item_price_overrides WHERE outlet_id = $1 AND section_id IS NULL AND channel_code IS NOT NULL",
    )
    .bind(source_outlet_id)
    .fetch_all(&mut **tx)
    .await?;
    let mut copied_prices = 0_i64;
    for (old_item, old_var, ch, price) in prices {
        let Some(&mapped_item) = item_map.get(&old_item) else { continue };
        let mapped_var = old_var.and_then(|ov| var_map.get(&ov).copied());
        sqlx::query(
            "INSERT INTO menu_item_price_overrides (id, tenant_id, outlet_id, menu_item_id, menu_item_variation_id, section_id, channel_code, price_minor) VALUES ($1, $2, $3, $4, $5, NULL, upper($6), $7) ON CONFLICT DO NOTHING",
        )
        .bind(new_id())
        .bind(tenant_id)
        .bind(target_outlet_id)
        .bind(mapped_item)
        .bind(mapped_var)
        .bind(&ch)
        .bind(price)
        .execute(&mut **tx)
        .await?;
        copied_prices += 1;
    }

    Ok((item_map.len() as i64, copied_prices))
}

/// Deep-duplicates a single menu item (including its variations, add-on links, and combo slots)
/// within the same outlet.
pub async fn duplicate_item_tx(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    item_id: Uuid,
) -> AppResult<(Uuid, Uuid)> {
    let new_item_id = new_id();
    let outlet_id: Option<Uuid> = sqlx::query_scalar(
        r#"
        INSERT INTO menu_items
          (id, tenant_id, outlet_id, category_id, name, short_code, description, image_url,
           item_type, item_kind, dietary_type, tags, order_types, prep_time_minutes,
           allow_decimals, unit_label, base_price_minor, packing_charge_minor, packing_charge_mode,
           tax_group_id, is_tax_inclusive, hsn_sac_code, kitchen_station, availability_schedule,
           external_code, has_variations, is_favorite, is_discountable, is_open_price,
           is_available, display_order, is_active, version)
        SELECT
          $2, tenant_id, outlet_id, category_id, name || ' (Copy)', NULL, description, image_url,
          item_type, item_kind, dietary_type, tags, order_types, prep_time_minutes,
          allow_decimals, unit_label, base_price_minor, packing_charge_minor, packing_charge_mode,
          tax_group_id, is_tax_inclusive, hsn_sac_code, kitchen_station, availability_schedule,
          external_code, has_variations, FALSE, is_discountable, is_open_price,
          is_available, display_order, is_active, 1
        FROM menu_items
        WHERE id = $1 AND tenant_id = $3
        RETURNING outlet_id
        "#,
    )
    .bind(item_id)
    .bind(new_item_id)
    .bind(tenant_id)
    .fetch_optional(&mut **tx)
    .await?;

    let Some(outlet_id) = outlet_id else {
        return Err(AppError::not_found("ITEM_NOT_FOUND", "Menu item not found."));
    };

    sqlx::query(
        "INSERT INTO menu_item_addon_groups (menu_item_id, addon_group_id, tenant_id, outlet_id, display_order) SELECT $2, addon_group_id, tenant_id, outlet_id, display_order FROM menu_item_addon_groups WHERE menu_item_id = $1",
    )
    .bind(item_id)
    .bind(new_item_id)
    .execute(&mut **tx)
    .await?;

    let vars: Vec<(Uuid, Option<Uuid>, String, Option<String>, i64, i64, Option<Uuid>, Option<String>, bool, bool, bool, i16)> = sqlx::query_as(
        "SELECT id, variation_template_id, name, sku, price_minor, packing_charge_minor, tax_group_id, kitchen_station, is_default, is_available, is_active, display_order FROM menu_item_variations WHERE menu_item_id = $1 ORDER BY display_order ASC",
    )
    .bind(item_id)
    .fetch_all(&mut **tx)
    .await?;
    for v in vars {
        let new_vid = new_id();
        sqlx::query(
            r#"
            INSERT INTO menu_item_variations
              (id, tenant_id, outlet_id, menu_item_id, variation_template_id, name, short_code, sku,
               price_minor, packing_charge_minor, tax_group_id, kitchen_station, is_default,
               is_available, is_active, display_order, version)
            VALUES ($1, $2, $3, $4, $5, $6, NULL, $7, $8, $9, $10, $11, $12, $13, $14, $15, 1)
            "#,
        )
        .bind(new_vid)
        .bind(tenant_id)
        .bind(outlet_id)
        .bind(new_item_id)
        .bind(v.1)
        .bind(&v.2)
        .bind(&v.3)
        .bind(v.4)
        .bind(v.5)
        .bind(v.6)
        .bind(&v.7)
        .bind(v.8)
        .bind(v.9)
        .bind(v.10)
        .bind(v.11)
        .execute(&mut **tx)
        .await?;
        sqlx::query(
            "INSERT INTO menu_item_variation_addon_groups (menu_item_variation_id, addon_group_id, tenant_id, outlet_id, display_order) SELECT $2, addon_group_id, tenant_id, outlet_id, display_order FROM menu_item_variation_addon_groups WHERE menu_item_variation_id = $1",
        )
        .bind(v.0)
        .bind(new_vid)
        .execute(&mut **tx)
        .await?;
    }

    let cgs: Vec<(Uuid, String, i16, i16, i16)> = sqlx::query_as(
        "SELECT id, name, min_select, max_select, display_order FROM menu_item_combo_groups WHERE combo_menu_item_id = $1 ORDER BY display_order ASC",
    )
    .bind(item_id)
    .fetch_all(&mut **tx)
    .await?;
    for (old_cg, name, min_s, max_s, ord) in cgs {
        let new_cg = new_id();
        sqlx::query(
            "INSERT INTO menu_item_combo_groups (id, tenant_id, outlet_id, combo_menu_item_id, name, min_select, max_select, display_order) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(new_cg)
        .bind(tenant_id)
        .bind(outlet_id)
        .bind(new_item_id)
        .bind(&name)
        .bind(min_s)
        .bind(max_s)
        .bind(ord)
        .execute(&mut **tx)
        .await?;
        sqlx::query(
            "INSERT INTO menu_item_combo_options (id, tenant_id, outlet_id, combo_group_id, menu_item_id, menu_item_variation_id, price_delta_minor, is_default, display_order) SELECT uuidv7(), tenant_id, outlet_id, $2, menu_item_id, menu_item_variation_id, price_delta_minor, is_default, display_order FROM menu_item_combo_options WHERE combo_group_id = $1",
        )
        .bind(old_cg)
        .bind(new_cg)
        .execute(&mut **tx)
        .await?;
    }

    Ok((new_item_id, outlet_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_dietary_tags_order_types_and_schedules() {
        assert_eq!(normalize_dietary_type(None).unwrap(), "VEG");
        assert_eq!(normalize_dietary_type(Some("nv")).unwrap(), "NON_VEG");
        assert!(normalize_dietary_type(Some("mystery")).is_err());

        assert_eq!(
            normalize_tags(Some(&["jain".into(), "JAIN".into(), "spicy".into()])).unwrap(),
            vec!["JAIN", "SPICY"]
        );
        assert!(normalize_tags(Some(&["UNKNOWN".into()])).is_err());

        assert!(normalize_order_types(Some(&[])).is_err());
        assert_eq!(
            normalize_order_types(Some(&["dine_in".into()])).unwrap(),
            vec!["DINE_IN"]
        );

        let ok = serde_json::json!({
            "enabled": true,
            "windows": [{ "days": [1,2,3,4,5], "start": "07:00", "end": "11:00" }]
        });
        assert!(validate_schedule_json(Some(&ok)).is_ok());

        let wrap = serde_json::json!({
            "enabled": true,
            "windows": [{ "days": [6,7], "start": "22:00", "end": "02:00" }]
        });
        assert!(validate_schedule_json(Some(&wrap)).is_ok());

        let same = serde_json::json!({
            "enabled": true,
            "windows": [{ "days": [1], "start": "10:00", "end": "10:00" }]
        });
        assert!(validate_schedule_json(Some(&same)).is_err());
    }
}
