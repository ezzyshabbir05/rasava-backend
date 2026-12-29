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
#[cfg(test)]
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

pub fn normalize_tags_against(raw: Option<&[String]>, allowed: &[String]) -> AppResult<Vec<String>> {
    let mut out = Vec::new();
    if let Some(list) = raw {
        for tag in list {
            let norm = tag.trim().to_ascii_uppercase();
            if norm.is_empty() {
                continue;
            }
            if !allowed.is_empty() && !allowed.iter().any(|t| t.eq_ignore_ascii_case(&norm)) {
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

pub fn normalize_tags(raw: Option<&[String]>) -> AppResult<Vec<String>> {
    let allowed: Vec<String> = ALLOWED_TAGS.iter().map(|s| s.to_string()).collect();
    normalize_tags_against(raw, &allowed)
}

pub fn normalize_order_types_against(raw: Option<&[String]>, allowed: &[String]) -> AppResult<Vec<String>> {
    let Some(list) = raw else {
        if allowed.is_empty() {
            return Ok(ALLOWED_ORDER_TYPES.iter().map(|s| s.to_string()).collect());
        }
        return Ok(allowed.to_vec());
    };
    let mut out = Vec::new();
    for ch in list {
        let norm = ch.trim().to_ascii_uppercase();
        if !allowed.is_empty() && !allowed.iter().any(|a| a.eq_ignore_ascii_case(&norm)) {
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
            "Enable at least one order type.",
        ));
    }
    Ok(out)
}

pub fn normalize_order_types(raw: Option<&[String]>) -> AppResult<Vec<String>> {
    let allowed: Vec<String> = ALLOWED_ORDER_TYPES.iter().map(|s| s.to_string()).collect();
    normalize_order_types_against(raw, &allowed)
}

pub fn normalize_unit_label_against(raw: Option<&str>, allowed: &[String]) -> AppResult<String> {
    let norm = raw.unwrap_or("pcs").trim().to_ascii_lowercase();
    if norm.is_empty() {
        return Err(AppError::bad_request("INVALID_UNIT", "Unit label cannot be blank."));
    }
    if !allowed.is_empty() && !allowed.iter().any(|u| u.eq_ignore_ascii_case(&norm)) {
        return Err(AppError::bad_request(
            "INVALID_UNIT",
            format!("Unsupported unit label '{norm}'."),
        ));
    }
    Ok(norm)
}

#[cfg(test)]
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


async fn clone_inline_addon_groups_tx(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    target_outlet_id: Uuid,
    src_item_id: Uuid,
    src_variation_id: Option<Uuid>,
    dst_item_id: Uuid,
    dst_variation_id: Option<Uuid>,
) -> AppResult<()> {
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
    let groups = sqlx::query_as::<_, AddonGrpRow>(
        r#"
        SELECT id, name, min_select, max_select, allow_multiple_per_option,
               max_quantity_per_option, display_order, is_active
        FROM addon_groups
        WHERE menu_item_id = $1
          AND menu_item_variation_id IS NOT DISTINCT FROM $2
        ORDER BY display_order ASC
        "#,
    )
    .bind(src_item_id)
    .bind(src_variation_id)
    .fetch_all(&mut **tx)
    .await?;

    for ag in groups {
        let new_gid = new_id();
        sqlx::query(
            r#"
            INSERT INTO addon_groups
              (id, tenant_id, outlet_id, menu_item_id, menu_item_variation_id,
               name, min_select, max_select, allow_multiple_per_option,
               max_quantity_per_option, display_order, is_active, version)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 1)
            "#,
        )
        .bind(new_gid)
        .bind(tenant_id)
        .bind(target_outlet_id)
        .bind(dst_item_id)
        .bind(dst_variation_id)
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
        let items = sqlx::query_as::<_, AddonItemRow>(
            "SELECT name, dietary_type, price_minor, is_default, is_available, is_active, display_order FROM addon_items WHERE addon_group_id = $1 ORDER BY display_order ASC",
        )
        .bind(ag.id)
        .fetch_all(&mut **tx)
        .await?;

        for ai in items {
            sqlx::query(
                r#"
                INSERT INTO addon_items
                  (id, tenant_id, outlet_id, addon_group_id, name, dietary_type,
                   price_minor, is_default, is_available, is_active, display_order, version)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 1)
                "#,
            )
            .bind(new_id())
            .bind(tenant_id)
            .bind(target_outlet_id)
            .bind(new_gid)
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
    }
    Ok(())
}

/// Deep-duplicates a single menu item (including its variations, inline add-on groups, and combo slots)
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
           gst_rate_bps, is_tax_inclusive, hsn_sac_code, kitchen_station, availability_schedule,
           has_variations, has_variation_addons, is_favorite, is_discountable, is_open_price,
           is_available, display_order, is_active, version)
        SELECT
          $2, tenant_id, outlet_id, category_id, name || ' (Copy)', NULL, description, image_url,
          item_type, item_kind, dietary_type, tags, order_types, prep_time_minutes,
          allow_decimals, unit_label, base_price_minor, packing_charge_minor, packing_charge_mode,
          gst_rate_bps, is_tax_inclusive, hsn_sac_code, kitchen_station, availability_schedule,
          has_variations, has_variation_addons, FALSE, is_discountable, is_open_price,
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

    clone_inline_addon_groups_tx(tx, tenant_id, outlet_id, item_id, None, new_item_id, None).await?;

    #[derive(FromRow)]
    struct DupVarRow {
        id: Uuid,
        name: String,
        price_minor: i64,
        packing_charge_minor: Option<i64>,
        gst_rate_bps: Option<i32>,
        kitchen_station: Option<String>,
        is_default: bool,
        is_available: bool,
        is_active: bool,
        display_order: i16,
    }
    let vars = sqlx::query_as::<_, DupVarRow>(
        "SELECT id, name, price_minor, packing_charge_minor, gst_rate_bps, kitchen_station, is_default, is_available, is_active, display_order FROM menu_item_variations WHERE menu_item_id = $1 ORDER BY display_order ASC",
    )
    .bind(item_id)
    .fetch_all(&mut **tx)
    .await?;
    for v in vars {
        let new_vid = new_id();
        sqlx::query(
            r#"
            INSERT INTO menu_item_variations
              (id, tenant_id, outlet_id, menu_item_id, name, short_code,
               price_minor, packing_charge_minor, gst_rate_bps, kitchen_station,
               is_default, is_available, is_active, display_order, version)
            VALUES ($1, $2, $3, $4, $5, NULL, $6, $7, $8, $9, $10, $11, $12, $13, 1)
            "#,
        )
        .bind(new_vid)
        .bind(tenant_id)
        .bind(outlet_id)
        .bind(new_item_id)
        .bind(&v.name)
        .bind(v.price_minor)
        .bind(v.packing_charge_minor)
        .bind(v.gst_rate_bps)
        .bind(&v.kitchen_station)
        .bind(v.is_default)
        .bind(v.is_available)
        .bind(v.is_active)
        .bind(v.display_order)
        .execute(&mut **tx)
        .await?;
        clone_inline_addon_groups_tx(tx, tenant_id, outlet_id, item_id, Some(v.id), new_item_id, Some(new_vid)).await?;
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
