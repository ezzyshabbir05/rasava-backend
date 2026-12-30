use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use chrono::{DateTime, Utc};
use serde::Deserialize;
use uuid::Uuid;

use crate::auth::StationAuth;
use crate::db::begin_admin_tx;
use crate::error::{AppError, AppResult};
use crate::routes::master_station::verify_station_pop;
use crate::services::outlet_defaults::ensure_outlet_defaults;
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct DeviceItemAvailabilityRequest {
    pub target_type: Option<String>,
    pub item_id: Option<Uuid>,
    pub target_id: Option<Uuid>,
    pub is_available: bool,
    pub auto_turn_on_at: Option<DateTime<Utc>>,
}

pub async fn device_set_item_availability(
    State(state): State<AppState>,
    headers: HeaderMap,
    device: StationAuth,
    Json(req): Json<DeviceItemAvailabilityRequest>,
) -> AppResult<Json<serde_json::Value>> {
    let now = Utc::now();
    let _client_proto = crate::protocol::check_protocol_compat(&headers)?;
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
    let turn_on = if req.is_available {
        None
    } else {
        req.auto_turn_on_at
    };

    let mut tx = begin_admin_tx(&state.db).await?;
    let rows = match target_type.as_str() {
        "VARIATION" => sqlx::query(
            "UPDATE menu_item_variations SET is_available = $3, auto_turn_on_at = $4, version = version + 1 WHERE id = $1 AND outlet_id = $2 AND tenant_id = $5",
        )
        .bind(target_id)
        .bind(device.outlet_id)
        .bind(req.is_available)
        .bind(turn_on)
        .bind(device.tenant_id)
        .execute(&mut *tx)
        .await?
        .rows_affected(),
        "ADDON_OPTION" => sqlx::query(
            "UPDATE addon_options SET is_available = $3, auto_turn_on_at = $4, version = version + 1 WHERE id = $1 AND outlet_id = $2 AND tenant_id = $5",
        )
        .bind(target_id)
        .bind(device.outlet_id)
        .bind(req.is_available)
        .bind(turn_on)
        .bind(device.tenant_id)
        .execute(&mut *tx)
        .await?
        .rows_affected(),
        "ITEM" => sqlx::query(
            "UPDATE menu_items SET is_available = $3, auto_turn_on_at = $4, version = version + 1 WHERE id = $1 AND outlet_id = $2 AND tenant_id = $5",
        )
        .bind(target_id)
        .bind(device.outlet_id)
        .bind(req.is_available)
        .bind(turn_on)
        .bind(device.tenant_id)
        .execute(&mut *tx)
        .await?
        .rows_affected(),
        other => {
            return Err(AppError::bad_request(
                "INVALID_TARGET_TYPE",
                format!(
                    "Unsupported target_type '{other}'. Expected ITEM, VARIATION, or ADDON_OPTION."
                ),
            ));
        }
    };

    if rows == 0 {
        return Err(AppError::not_found(
            "TARGET_NOT_FOUND",
            "Catalog target not found for this outlet.",
        ));
    }

    ensure_outlet_defaults(&mut tx, device.tenant_id, device.outlet_id).await?;
    let ver: i64 = sqlx::query_scalar(
        "UPDATE outlet_sync_cursors SET catalog_version = catalog_version + 1 WHERE outlet_id = $1 RETURNING catalog_version",
    )
    .bind(device.outlet_id)
    .fetch_one(&mut *tx)
    .await?;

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
