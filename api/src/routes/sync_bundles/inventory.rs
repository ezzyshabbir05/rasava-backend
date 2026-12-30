use std::collections::HashSet;

use serde_json::{json, Value};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::error::AppResult;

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
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;
    let units: Vec<(Uuid, String, i64)> = sqlx::query_as(
        "SELECT inventory_item_id, unit_code, factor_to_base_th FROM inventory_item_units WHERE outlet_id = $1",
    )
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;
    let recs: Vec<(Uuid, String, Uuid, i64, String, i64)> = sqlx::query_as(
        "SELECT id, target_type, target_id, yield_qty_th, yield_unit_code, version FROM recipes WHERE outlet_id = $1 AND is_active = TRUE",
    )
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;
    let lines: Vec<(Uuid, Uuid, String, i64, i64, i32)> = sqlx::query_as(
        "SELECT recipe_id, inventory_item_id, unit_code, input_qty_th, base_qty_th, yield_loss_bps FROM recipe_lines WHERE outlet_id = $1",
    )
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let mut seen_items = HashSet::new();
    let item_json: Vec<Value> = items
        .into_iter()
        .filter(|m| seen_items.insert(m.0))
        .map(|m| {
            json!({
                "id": m.0, "name": m.1, "category": m.2, "item_class": m.3,
                "base_unit_code": m.4, "cloud_stock_th": m.5, "reorder_level_th": m.6,
                "avg_unit_cost_mp": m.7, "track_expiry": m.8, "version": m.9,
            })
        })
        .collect();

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
