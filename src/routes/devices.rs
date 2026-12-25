use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use crate::domain::sync_code::hash_sync_code;
use crate::domain::{new_id, DeviceRole};
use uuid::Uuid;

use crate::auth::{extract_client_ip, parse_device_role, sign_device_token, DeviceAuth};
use crate::db::{begin_admin_tx, record_audit};
use crate::error::{AppError, AppResult};
use crate::licensing::{fetch_outlet_license, issue_signed_lease, LicenseSummary};
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct PairDeviceRequest {
    pub sync_code: String,
    pub device_name: String,
    pub device_pubkey_b64: String,
    pub os_info: Option<String>,
    pub app_version: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct OutletSnapshot {
    pub outlet_id: Uuid,
    pub tenant_id: Uuid,
    pub outlet_code: String,
    pub trade_name: String,
    pub legal_name: String,
    pub gstin: Option<String>,
    pub gst_state_code: Option<String>,
    pub fssai_number: Option<String>,
    pub address_line1: String,
    pub city: String,
    pub state_name: String,
    pub pincode: String,
    pub phone: String,
    pub timezone: String,
    pub financial_year_start: i16,
    pub day_cutoff_hour: i16,
}

#[derive(Debug, Serialize)]
pub struct PairDeviceResponse {
    pub device_id: Uuid,
    pub device_code: String,
    pub device_role: DeviceRole,
    pub device_token: String,
    pub server_ed25519_kid: String,
    pub server_ed25519_pubkey_b64: String,
    pub outlet: OutletSnapshot,
    pub license: LicenseSummary,
    pub license_lease_jwt: String,
    pub server_time_utc: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct HeartbeatRequest {
    pub app_version: Option<String>,
    pub os_info: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct HeartbeatResponse {
    pub device_status: String,
    pub outlet: OutletSnapshot,
    pub license: LicenseSummary,
    pub license_lease_jwt: String,
    pub server_time_utc: DateTime<Utc>,
}

async fn load_outlet_snapshot(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    outlet_id: Uuid,
) -> AppResult<OutletSnapshot> {
    let row: (Uuid, Uuid, String, String, String, Option<String>, Option<String>, Option<String>, String, String, String, String, String, String, i16, i16) =
        sqlx::query_as(
            r#"
            SELECT
              id, tenant_id, outlet_code, trade_name, legal_name,
              gstin::text, gst_state_code::text, fssai_number::text,
              address_line1, city, state_name, pincode::text, phone,
              timezone, financial_year_start, day_cutoff_hour
            FROM outlets
            WHERE id = $1
            "#,
        )
        .bind(outlet_id)
        .fetch_one(&mut **tx)
        .await?;

    Ok(OutletSnapshot {
        outlet_id: row.0,
        tenant_id: row.1,
        outlet_code: row.2,
        trade_name: row.3,
        legal_name: row.4,
        gstin: row.5,
        gst_state_code: row.6,
        fssai_number: row.7,
        address_line1: row.8,
        city: row.9,
        state_name: row.10,
        pincode: row.11,
        phone: row.12,
        timezone: row.13,
        financial_year_start: row.14,
        day_cutoff_hour: row.15,
    })
}

/// Exchanges a single-use Sync Code for device credentials + Ed25519-signed offline license lease.
/// Uses `SELECT ... FOR UPDATE` so two PCs racing with the same code can never both succeed.
pub async fn pair_device(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<PairDeviceRequest>,
) -> AppResult<(StatusCode, Json<PairDeviceResponse>)> {
    if req.device_name.trim().is_empty() {
        return Err(AppError::bad_request("INVALID_DEVICE_NAME", "Device name is required"));
    }
    if req.device_pubkey_b64.trim().len() < 16 {
        return Err(AppError::bad_request("INVALID_PUBKEY", "Valid device public key is required"));
    }

    let code_hash = hash_sync_code(&req.sync_code);
    let ip = extract_client_ip(&headers);
    let now = Utc::now();

    let mut tx = begin_admin_tx(&state.db).await?;
    let sc: Option<(Uuid, Uuid, Uuid, String, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT id, tenant_id, outlet_id, target_role::text, status::text, expires_at
        FROM sync_codes
        WHERE code_hash = $1
        FOR UPDATE
        "#,
    )
    .bind(&code_hash)
    .fetch_optional(&mut *tx)
    .await?;

    let Some((sc_id, tenant_id, outlet_id, role_text, status_text, expires_at)) = sc else {
        return Err(AppError::unauthorized("SYNC_CODE_INVALID", "Sync Code is invalid"));
    };

    match status_text.as_str() {
        "USED" => return Err(AppError::conflict("SYNC_CODE_ALREADY_USED", "This Sync Code has already been used")),
        "REVOKED" => return Err(AppError::forbidden("SYNC_CODE_REVOKED", "This Sync Code has been revoked")),
        "EXPIRED" => return Err(AppError::unauthorized("SYNC_CODE_EXPIRED", "This Sync Code has expired")),
        _ => {}
    }
    if expires_at <= now {
        sqlx::query("UPDATE sync_codes SET status = 'EXPIRED' WHERE id = $1")
            .bind(sc_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Err(AppError::unauthorized("SYNC_CODE_EXPIRED", "This Sync Code has expired"));
    }

    let license = fetch_outlet_license(&mut tx, outlet_id).await?.into_summary(now);
    if !license.allows_pos_access {
        return Err(AppError::forbidden(
            "LICENSE_INACTIVE",
            "This outlet's license is not active. Please contact Rasava support to activate or renew.",
        ));
    }

    // Unlimited devices per outlet license — no terminal cap check required.
    let device_role = parse_device_role(&role_text);
    let device_id = new_id();
    let id_str = device_id.simple().to_string();
    let prefix = match device_role {
        DeviceRole::MasterPc => "POS-M",
        DeviceRole::SecondaryPc => "POS-S",
        DeviceRole::Captain => "CAP",
        DeviceRole::Kds => "KDS",
    };
    let device_code = format!("{prefix}-{}", &id_str[id_str.len() - 5..].to_ascii_uppercase());

    sqlx::query(
        r#"
        INSERT INTO devices
          (id, tenant_id, outlet_id, device_code, device_name, role, status, device_pubkey_b64, os_info, app_version, last_ip, last_seen_at)
        VALUES
          ($1, $2, $3, $4, $5, $6::device_role, 'ACTIVE', $7, $8, $9, $10, now())
        "#,
    )
    .bind(device_id)
    .bind(tenant_id)
    .bind(outlet_id)
    .bind(&device_code)
    .bind(req.device_name.trim())
    .bind(device_role.as_str())
    .bind(req.device_pubkey_b64.trim())
    .bind(req.os_info.as_deref().map(str::trim))
    .bind(req.app_version.as_deref().map(str::trim))
    .bind(ip.as_deref())
    .execute(&mut *tx)
    .await?;

    sqlx::query("UPDATE sync_codes SET status = 'USED', used_at = now(), used_by_device = $2 WHERE id = $1")
        .bind(sc_id)
        .bind(device_id)
        .execute(&mut *tx)
        .await?;

    let outlet = load_outlet_snapshot(&mut tx, outlet_id).await?;
    let lease_jwt = issue_signed_lease(
        &state.config,
        device_id,
        tenant_id,
        outlet_id,
        device_role,
        &license,
        now,
    )?;
    let device_token = sign_device_token(&state.config, device_id, tenant_id, outlet_id, device_role)?;

    record_audit(
        &mut tx,
        Some(tenant_id),
        Some(outlet_id),
        None,
        Some("DEVICE"),
        "DEVICE_PAIR",
        "device",
        Some(device_id),
        serde_json::json!({ "device_code": device_code, "device_name": req.device_name.trim(), "role": device_role.as_str() }),
        ip.as_deref(),
    )
    .await?;
    tx.commit().await?;

    Ok((
        StatusCode::OK,
        Json(PairDeviceResponse {
            device_id,
            device_code,
            device_role,
            device_token,
            server_ed25519_kid: state.config.license_signing_kid.clone(),
            server_ed25519_pubkey_b64: state.config.license_public_key_b64.clone(),
            outlet,
            license,
            license_lease_jwt: lease_jwt,
            server_time_utc: now,
        }),
    ))
}

pub async fn heartbeat(
    State(state): State<AppState>,
    headers: HeaderMap,
    device: DeviceAuth,
    Json(req): Json<HeartbeatRequest>,
) -> AppResult<Json<HeartbeatResponse>> {
    let ip = extract_client_ip(&headers);
    let now = Utc::now();

    let mut tx = begin_admin_tx(&state.db).await?;
    let row: Option<(String,)> = sqlx::query_as("SELECT status::text FROM devices WHERE id = $1")
        .bind(device.device_id)
        .fetch_optional(&mut *tx)
        .await?;

    let Some((status_text,)) = row else {
        return Err(AppError::unauthorized("DEVICE_NOT_FOUND", "Device registration not found"));
    };

    if status_text == "ACTIVE" {
        sqlx::query(
            "UPDATE devices SET last_seen_at = now(), last_ip = COALESCE($2, last_ip), app_version = COALESCE($3, app_version), os_info = COALESCE($4, os_info) WHERE id = $1",
        )
        .bind(device.device_id)
        .bind(ip.as_deref())
        .bind(req.app_version.as_deref())
        .bind(req.os_info.as_deref())
        .execute(&mut *tx)
        .await?;
    }

    let outlet = load_outlet_snapshot(&mut tx, device.outlet_id).await?;
    let license = fetch_outlet_license(&mut tx, device.outlet_id).await?.into_summary(now);
    let lease_jwt = issue_signed_lease(
        &state.config,
        device.device_id,
        device.tenant_id,
        device.outlet_id,
        device.role,
        &license,
        now,
    )?;
    tx.commit().await?;

    Ok(Json(HeartbeatResponse {
        device_status: status_text,
        outlet,
        license,
        license_lease_jwt: lease_jwt,
        server_time_utc: now,
    }))
}

pub async fn unlink_self(
    State(state): State<AppState>,
    headers: HeaderMap,
    device: DeviceAuth,
) -> AppResult<StatusCode> {
    let mut tx = begin_admin_tx(&state.db).await?;
    sqlx::query("UPDATE devices SET status = 'UNLINKED', revoked_at = now(), revoked_reason = 'Self-unlinked by client PC' WHERE id = $1")
        .bind(device.device_id)
        .execute(&mut *tx)
        .await?;
    record_audit(
        &mut tx,
        Some(device.tenant_id),
        Some(device.outlet_id),
        None,
        Some("DEVICE"),
        "DEVICE_SELF_UNLINK",
        "device",
        Some(device.device_id),
        serde_json::json!({}),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
