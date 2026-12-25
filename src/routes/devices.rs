use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::IntoResponse;
use axum::Json;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::{DateTime, Utc};
use ed25519_dalek::{Signature, Verifier};
use serde::{Deserialize, Serialize};
use std::convert::Infallible;
use std::time::Duration;
use crate::domain::lease::verifying_key_from_b64;
use crate::domain::sync_code::{code_prefix, hash_sync_code, is_valid_sync_code_format};
use crate::domain::{new_id, DeviceRole};
use uuid::Uuid;

use crate::auth::{extract_client_ip, generate_device_token, DeviceAuth};
use crate::db::{begin_admin_tx, record_audit};
use crate::error::{AppError, AppResult};
use crate::services::licensing::{fetch_outlet_license, issue_signed_lease, LicenseSummary};
use crate::state::AppState;

const DEVICE_TOKEN_ROTATE_DAYS: i64 = 30;
const DEVICE_TOKEN_GRACE_MINUTES: i64 = 10;

/// Public read-only server clock endpoint so drifted POS PCs (>5 min skew) can diagnose
/// `DEVICE_POP_EXPIRED` errors and prompt the operator to enable automatic date & time.
pub async fn server_time() -> Json<serde_json::Value> {
    let now = Utc::now();
    Json(serde_json::json!({
        "server_time_utc": now,
        "server_unix": now.timestamp(),
    }))
}

#[derive(Debug, Deserialize)]
pub struct PairDeviceRequest {
    pub sync_code: String,
    pub device_pubkey_b64: String,
    pub os_info: Option<String>,
    pub app_version: Option<String>,
    pub hardware_id_hash: Option<String>,
    pub expected_outlet_id: Option<Uuid>,
}

const PAIR_RATE_WINDOW_MINS: i64 = 15;
const PAIR_MAX_FAILED_PER_WINDOW: i64 = 10;
const PAIR_MAX_TOTAL_PER_WINDOW: i64 = 25;

async fn record_pair_attempt(
    pool: &sqlx::PgPool,
    ip: &str,
    prefix: Option<&str>,
    outcome: &str,
    outlet_id: Option<Uuid>,
) {
    let _ = sqlx::query(
        "INSERT INTO sync_code_attempts (id, ip_address, code_prefix, outcome, outlet_id) VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(new_id())
    .bind(ip)
    .bind(prefix)
    .bind(outcome)
    .bind(outlet_id)
    .execute(pool)
    .await;
}

fn validate_hardware_hash(raw: Option<&str>) -> AppResult<Option<String>> {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if s.len() != 64 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AppError::bad_request(
            "INVALID_HARDWARE_HASH",
            "Hardware fingerprint hash must be a 64-character SHA-256 hex digest",
        ));
    }
    Ok(Some(s.to_ascii_lowercase()))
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
    pub device_name: String,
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

#[derive(Debug, Deserialize)]
pub struct PairPreviewRequest {
    pub sync_code: String,
}

#[derive(Debug, Serialize)]
pub struct PairPreviewResponse {
    pub outlet_id: Uuid,
    pub outlet_code: String,
    pub trade_name: String,
    pub city: String,
    pub state_name: String,
    pub device_code: String,
    pub device_name: String,
    pub role: DeviceRole,
    pub is_transfer: bool,
    pub replaces_device_code: Option<String>,
    pub replaces_device_name: Option<String>,
    pub expires_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct AppUpdateInfo {
    pub status: &'static str, // "OK" | "RECOMMENDED" | "REQUIRED"
    pub min_version: String,
    pub latest_version: String,
}

#[derive(Debug, Serialize)]
pub struct HeartbeatSyncCursors {
    pub settings_version: i64,
    pub staff_version: i64,
    pub catalog_version: i64,
    pub tables_version: i64,
}

#[derive(Debug, Serialize)]
pub struct HeartbeatResponse {
    pub device_status: String,
    pub outlet: OutletSnapshot,
    pub license: LicenseSummary,
    pub license_lease_jwt: String,
    pub server_time_utc: DateTime<Utc>,
    pub app_update: AppUpdateInfo,
    pub sync_cursors: HeartbeatSyncCursors,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub new_device_token: Option<String>,
}

fn parse_semver_tuple(v: &str) -> (u32, u32, u32) {
    let clean = v.trim().trim_start_matches('v');
    let mut parts = clean.split(['.', '-', '+']);
    let maj = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let min = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let pat = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    (maj, min, pat)
}

fn evaluate_app_update(client_ver: Option<&str>, min_ver: &str, latest_ver: &str) -> AppUpdateInfo {
    let status = match client_ver.map(str::trim).filter(|s| !s.is_empty()) {
        Some(cv) => {
            let c = parse_semver_tuple(cv);
            if c < parse_semver_tuple(min_ver) {
                "REQUIRED"
            } else if c < parse_semver_tuple(latest_ver) {
                "RECOMMENDED"
            } else {
                "OK"
            }
        }
        None => "OK",
    };
    AppUpdateInfo {
        status,
        min_version: min_ver.to_string(),
        latest_version: latest_ver.to_string(),
    }
}

/// Verifies Ed25519 Proof-of-Possession on device requests so stolen bearer tokens alone cannot impersonate a Master Station.
pub fn verify_device_pop_public(
    headers: &HeaderMap,
    device_id: Uuid,
    stored_pubkey_b64: &str,
    now_ts: i64,
) -> AppResult<()> {
    verify_device_pop(headers, device_id, stored_pubkey_b64, now_ts)
}

fn verify_device_pop(
    headers: &HeaderMap,
    device_id: Uuid,
    stored_pubkey_b64: &str,
    now_ts: i64,
) -> AppResult<()> {
    let ts_raw = headers
        .get("x-device-timestamp")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .ok_or_else(|| AppError::unauthorized("DEVICE_POP_REQUIRED", "Missing device signature timestamp"))?;
    let sig_raw = headers
        .get("x-device-signature")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .ok_or_else(|| AppError::unauthorized("DEVICE_POP_REQUIRED", "Missing device signature"))?;

    let ts: i64 = ts_raw
        .parse()
        .map_err(|_| AppError::unauthorized("DEVICE_POP_INVALID", "Invalid device signature timestamp"))?;
    if (now_ts - ts).abs() > 300 {
        return Err(AppError::unauthorized(
            "DEVICE_POP_EXPIRED",
            "Device clock is out of sync by more than 5 minutes. Enable automatic date & time.",
        ));
    }

    let vk = verifying_key_from_b64(stored_pubkey_b64)
        .map_err(|_| AppError::internal("stored device public key is invalid"))?;
    let sig_bytes = URL_SAFE_NO_PAD
        .decode(sig_raw)
        .map_err(|_| AppError::unauthorized("DEVICE_POP_INVALID", "Malformed device signature"))?;
    let sig_arr: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| AppError::unauthorized("DEVICE_POP_INVALID", "Invalid device signature length"))?;
    let sig = Signature::from_bytes(&sig_arr);

    let msg = format!("{ts}.{device_id}");
    vk.verify(msg.as_bytes(), &sig)
        .map_err(|_| AppError::unauthorized("DEVICE_POP_INVALID", "Device signature verification failed"))
}

async fn load_outlet_snapshot(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    outlet_id: Uuid,
) -> AppResult<OutletSnapshot> {
    type OutletSnapRow = (Uuid, Uuid, String, String, String, Option<String>, Option<String>, Option<String>, String, String, String, String, String, String, i16, i16);
    let row: OutletSnapRow = sqlx::query_as(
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

/// Read-only preview of a Sync Code so the Master PC can display outlet, server-assigned
/// terminal name/ID, and any transfer warning before consuming the code.
pub async fn preview_sync_code(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<PairPreviewRequest>,
) -> AppResult<Json<PairPreviewResponse>> {
    let ip = extract_client_ip(&headers);
    let ip_key = ip.as_deref().unwrap_or("unknown");
    let prefix = code_prefix(&req.sync_code);
    let prefix_opt = if prefix.is_empty() { None } else { Some(prefix.as_str()) };

    let (failed_cnt, total_cnt): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
          COUNT(*) FILTER (WHERE outcome <> 'SUCCESS')::bigint,
          COUNT(*)::bigint
        FROM sync_code_attempts
        WHERE ip_address = $1
          AND attempted_at > now() - make_interval(mins => $2::int)
        "#,
    )
    .bind(ip_key)
    .bind(PAIR_RATE_WINDOW_MINS as i32)
    .fetch_one(&state.db)
    .await?;

    if failed_cnt >= PAIR_MAX_FAILED_PER_WINDOW || total_cnt >= PAIR_MAX_TOTAL_PER_WINDOW {
        record_pair_attempt(&state.db, ip_key, prefix_opt, "RATE_LIMITED", None).await;
        return Err(AppError::too_many_requests(
            "PAIR_RATE_LIMITED",
            "Too many pairing attempts from this network. Please wait 15 minutes and try again.",
        ));
    }

    if !is_valid_sync_code_format(&req.sync_code) {
        record_pair_attempt(&state.db, ip_key, prefix_opt, "BAD_FORMAT", None).await;
        return Err(AppError::bad_request(
            "SYNC_CODE_INVALID_FORMAT",
            "Sync Code must be 12 characters (XXXX-XXXX-XXXX) without 0, O, 1, or I.",
        ));
    }

    let code_hash = hash_sync_code(&req.sync_code);
    let now = Utc::now();
    let mut tx = begin_admin_tx(&state.db).await?;

    type PreviewSyncRow = (Uuid, Uuid, String, DateTime<Utc>, bool, Option<Uuid>, String, String);
    let sc: Option<PreviewSyncRow> = sqlx::query_as(
            r#"
            SELECT id, outlet_id, status::text, expires_at, is_transfer, replaces_device_id,
                   assigned_device_code, assigned_device_name
            FROM sync_codes
            WHERE code_hash = $1
            "#,
        )
        .bind(&code_hash)
        .fetch_optional(&mut *tx)
        .await?;

    let Some((sc_id, outlet_id, status_text, expires_at, is_transfer, replaces_device_id, device_code, device_name)) = sc
    else {
        drop(tx);
        record_pair_attempt(&state.db, ip_key, prefix_opt, "INVALID", None).await;
        return Err(AppError::unauthorized("SYNC_CODE_INVALID", "Sync Code is invalid"));
    };

    if status_text != "ACTIVE" {
        drop(tx);
        record_pair_attempt(&state.db, ip_key, prefix_opt, &status_text, Some(outlet_id)).await;
        return match status_text.as_str() {
            "USED" => Err(AppError::conflict("SYNC_CODE_ALREADY_USED", "This Sync Code has already been used")),
            "REVOKED" => Err(AppError::forbidden("SYNC_CODE_REVOKED", "This Sync Code has been revoked")),
            _ => Err(AppError::unauthorized("SYNC_CODE_EXPIRED", "This Sync Code has expired")),
        };
    }
    if expires_at <= now {
        sqlx::query("UPDATE sync_codes SET status = 'EXPIRED' WHERE id = $1")
            .bind(sc_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        record_pair_attempt(&state.db, ip_key, prefix_opt, "EXPIRED", Some(outlet_id)).await;
        return Err(AppError::unauthorized("SYNC_CODE_EXPIRED", "This Sync Code has expired"));
    }

    let license = fetch_outlet_license(&mut tx, outlet_id).await?.into_summary(now);
    if !license.allows_pos_access {
        drop(tx);
        record_pair_attempt(&state.db, ip_key, prefix_opt, "LICENSE_INACTIVE", Some(outlet_id)).await;
        return Err(AppError::forbidden(
            "LICENSE_INACTIVE",
            "This outlet's license is not active. Please contact Rasava support to activate or renew.",
        ));
    }

    let outlet: (String, String, String, String) = sqlx::query_as(
        "SELECT outlet_code, trade_name, city, state_name FROM outlets WHERE id = $1",
    )
    .bind(outlet_id)
    .fetch_one(&mut *tx)
    .await?;

    let (replaces_device_code, replaces_device_name) = match replaces_device_id {
        Some(old_id) => {
            let row: Option<(String, String)> = sqlx::query_as(
                "SELECT device_code, device_name FROM devices WHERE id = $1",
            )
            .bind(old_id)
            .fetch_optional(&mut *tx)
            .await?;
            match row {
                Some((c, n)) => (Some(c), Some(n)),
                None => (None, None),
            }
        }
        None => (None, None),
    };

    tx.commit().await?;
    Ok(Json(PairPreviewResponse {
        outlet_id,
        outlet_code: outlet.0,
        trade_name: outlet.1,
        city: outlet.2,
        state_name: outlet.3,
        device_code,
        device_name,
        role: DeviceRole::MasterPc,
        is_transfer,
        replaces_device_code,
        replaces_device_name,
        expires_at,
    }))
}

/// Exchanges a single-use Sync Code for device credentials + Ed25519-signed offline license lease.
/// Uses persistent DB rate limiting, strict format & Ed25519 key checks, and `SELECT ... FOR UPDATE`
/// so two PCs racing with the same code can never both succeed.
pub async fn pair_device(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<PairDeviceRequest>,
) -> AppResult<(StatusCode, Json<PairDeviceResponse>)> {
    let ip = extract_client_ip(&headers);
    let ip_key = ip.as_deref().unwrap_or("unknown");
    let prefix = code_prefix(&req.sync_code);
    let prefix_opt = if prefix.is_empty() { None } else { Some(prefix.as_str()) };

    // Persistent sliding-window brute-force protection (survives container restarts)
    let (failed_cnt, total_cnt): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
          COUNT(*) FILTER (WHERE outcome <> 'SUCCESS')::bigint,
          COUNT(*)::bigint
        FROM sync_code_attempts
        WHERE ip_address = $1
          AND attempted_at > now() - make_interval(mins => $2::int)
        "#,
    )
    .bind(ip_key)
    .bind(PAIR_RATE_WINDOW_MINS as i32)
    .fetch_one(&state.db)
    .await?;

    if failed_cnt >= PAIR_MAX_FAILED_PER_WINDOW || total_cnt >= PAIR_MAX_TOTAL_PER_WINDOW {
        record_pair_attempt(&state.db, ip_key, prefix_opt, "RATE_LIMITED", None).await;
        return Err(AppError::too_many_requests(
            "PAIR_RATE_LIMITED",
            "Too many pairing attempts from this network. Please wait 15 minutes and try again.",
        ));
    }

    if verifying_key_from_b64(&req.device_pubkey_b64).is_err() {
        record_pair_attempt(&state.db, ip_key, prefix_opt, "BAD_PUBKEY", None).await;
        return Err(AppError::bad_request(
            "INVALID_PUBKEY",
            "Device public key must be a valid base64url-encoded 32-byte Ed25519 key",
        ));
    }
    let hardware_id_hash = validate_hardware_hash(req.hardware_id_hash.as_deref())?;

    if !is_valid_sync_code_format(&req.sync_code) {
        record_pair_attempt(&state.db, ip_key, prefix_opt, "BAD_FORMAT", None).await;
        return Err(AppError::bad_request(
            "SYNC_CODE_INVALID_FORMAT",
            "Sync Code must be 12 characters (XXXX-XXXX-XXXX) without 0, O, 1, or I.",
        ));
    }

    let code_hash = hash_sync_code(&req.sync_code);
    let now = Utc::now();

    let mut tx = begin_admin_tx(&state.db).await?;
    type PairSyncRow = (Uuid, Uuid, Uuid, String, DateTime<Utc>, bool, Option<Uuid>, String, String);
    let sc: Option<PairSyncRow> = sqlx::query_as(
        r#"
        SELECT id, tenant_id, outlet_id, status::text, expires_at, is_transfer, replaces_device_id,
               assigned_device_code, assigned_device_name
        FROM sync_codes
        WHERE code_hash = $1
        FOR UPDATE
        "#,
    )
    .bind(&code_hash)
    .fetch_optional(&mut *tx)
    .await?;

    let Some((sc_id, tenant_id, outlet_id, status_text, expires_at, is_transfer, replaces_device_id, device_code, device_name)) = sc else {
        drop(tx);
        record_pair_attempt(&state.db, ip_key, prefix_opt, "INVALID", None).await;
        return Err(AppError::unauthorized("SYNC_CODE_INVALID", "Sync Code is invalid"));
    };

    // Serialize all license & Master-Station state changes per outlet
    let _lic_lock: (Uuid,) = sqlx::query_as("SELECT id FROM outlet_licenses WHERE outlet_id = $1 FOR UPDATE")
        .bind(outlet_id)
        .fetch_one(&mut *tx)
        .await?;

    if let Some(expected_oid) = req.expected_outlet_id
        && expected_oid != outlet_id
    {
        drop(tx);
        record_pair_attempt(&state.db, ip_key, prefix_opt, "OUTLET_MISMATCH", Some(outlet_id)).await;
        return Err(AppError::bad_request(
            "OUTLET_MISMATCH",
            "This Sync Code does not belong to the expected outlet.",
        ));
    }

    match status_text.as_str() {
        "USED" => {
            drop(tx);
            record_pair_attempt(&state.db, ip_key, prefix_opt, "USED", Some(outlet_id)).await;
            return Err(AppError::conflict("SYNC_CODE_ALREADY_USED", "This Sync Code has already been used"));
        }
        "REVOKED" => {
            drop(tx);
            record_pair_attempt(&state.db, ip_key, prefix_opt, "REVOKED", Some(outlet_id)).await;
            return Err(AppError::forbidden("SYNC_CODE_REVOKED", "This Sync Code has been revoked"));
        }
        "EXPIRED" => {
            drop(tx);
            record_pair_attempt(&state.db, ip_key, prefix_opt, "EXPIRED", Some(outlet_id)).await;
            return Err(AppError::unauthorized("SYNC_CODE_EXPIRED", "This Sync Code has expired"));
        }
        _ => {}
    }
    if expires_at <= now {
        sqlx::query("UPDATE sync_codes SET status = 'EXPIRED' WHERE id = $1")
            .bind(sc_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        record_pair_attempt(&state.db, ip_key, prefix_opt, "EXPIRED", Some(outlet_id)).await;
        return Err(AppError::unauthorized("SYNC_CODE_EXPIRED", "This Sync Code has expired"));
    }

    let license = fetch_outlet_license(&mut tx, outlet_id).await?.into_summary(now);
    if !license.allows_pos_access {
        drop(tx);
        record_pair_attempt(&state.db, ip_key, prefix_opt, "LICENSE_INACTIVE", Some(outlet_id)).await;
        return Err(AppError::forbidden(
            "LICENSE_INACTIVE",
            "This outlet's license is not active. Please contact Rasava support to activate or renew.",
        ));
    }

    let existing_active_key: Option<(Uuid,)> = sqlx::query_as(
        "SELECT id FROM devices WHERE device_pubkey_b64 = $1 AND status = 'ACTIVE'",
    )
    .bind(req.device_pubkey_b64.trim())
    .fetch_optional(&mut *tx)
    .await?;
    if existing_active_key.is_some() {
        drop(tx);
        record_pair_attempt(&state.db, ip_key, prefix_opt, "DUPLICATE_PUBKEY", Some(outlet_id)).await;
        return Err(AppError::conflict(
            "DEVICE_KEY_ALREADY_ACTIVE",
            "This device key is already paired and active.",
        ));
    }

    let device_role = DeviceRole::MasterPc;
    let device_id = new_id();

    // Enforce strictly 1 active Master Station per outlet with atomic non-disruptive transfer
    let active_master: Option<(Uuid, String)> = sqlx::query_as(
        "SELECT id, device_code FROM devices WHERE outlet_id = $1 AND role = 'MASTER_PC' AND status = 'ACTIVE' FOR UPDATE",
    )
    .bind(outlet_id)
    .fetch_optional(&mut *tx)
    .await?;

    let mut transferred_from: Option<(Uuid, String)> = None;
    match (active_master, is_transfer) {
        (Some((old_id, old_code)), true) => {
            if replaces_device_id != Some(old_id) {
                drop(tx);
                record_pair_attempt(&state.db, ip_key, prefix_opt, "TRANSFER_TARGET_CHANGED", Some(outlet_id)).await;
                return Err(AppError::conflict(
                    "TRANSFER_TARGET_CHANGED",
                    "The active Master Station changed since this transfer code was generated. Please issue a fresh transfer code.",
                ));
            }
            sqlx::query(
                "UPDATE devices SET status = 'REVOKED', revoked_at = now(), revoked_reason = $2 WHERE id = $1",
            )
            .bind(old_id)
            .bind(format!("Master Station transferred to {device_code}"))
            .execute(&mut *tx)
            .await?;

            sqlx::query(
                "UPDATE outlet_licenses SET license_version = license_version + 1 WHERE outlet_id = $1",
            )
            .bind(outlet_id)
            .execute(&mut *tx)
            .await?;

            transferred_from = Some((old_id, old_code));
        }
        (Some((_, old_code)), false) => {
            drop(tx);
            record_pair_attempt(&state.db, ip_key, prefix_opt, "MASTER_ALREADY_ACTIVE", Some(outlet_id)).await;
            return Err(AppError::conflict(
                "MASTER_ALREADY_ACTIVE",
                format!(
                    "Master Station {old_code} is already active for this outlet. Generate a Transfer Sync Code to replace it."
                ),
            ));
        }
        (None, true) | (None, false) => {}
    }

    sqlx::query(
        r#"
        INSERT INTO devices
          (id, tenant_id, outlet_id, device_code, device_name, role, status, device_pubkey_b64, os_info, app_version, last_ip, last_seen_at, hardware_id_hash)
        VALUES
          ($1, $2, $3, $4, $5, 'MASTER_PC', 'ACTIVE', $6, $7, $8, $9, now(), $10)
        "#,
    )
    .bind(device_id)
    .bind(tenant_id)
    .bind(outlet_id)
    .bind(&device_code)
    .bind(&device_name)
    .bind(req.device_pubkey_b64.trim())
    .bind(req.os_info.as_deref().map(str::trim))
    .bind(req.app_version.as_deref().map(str::trim))
    .bind(ip.as_deref())
    .bind(hardware_id_hash.as_deref())
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "UPDATE sync_codes SET status = 'USED', used_at = now(), used_by_device = $2, used_ip = $3 WHERE id = $1",
    )
    .bind(sc_id)
    .bind(device_id)
    .bind(ip.as_deref())
    .execute(&mut *tx)
    .await?;

    // Revoke any other lingering unused ACTIVE codes for this outlet now that Master is bound
    sqlx::query(
        "UPDATE sync_codes SET status = 'REVOKED', revoked_at = now(), revoked_reason = 'Outlet Master Station already paired' WHERE outlet_id = $1 AND status = 'ACTIVE' AND id <> $2",
    )
    .bind(outlet_id)
    .bind(sc_id)
    .execute(&mut *tx)
    .await?;

    // Reload license after potential version bump on transfer
    let license = fetch_outlet_license(&mut tx, outlet_id).await?.into_summary(now);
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
    let (device_token, token_hash) = generate_device_token();
    sqlx::query(
        "INSERT INTO device_tokens (device_id, token_hash, rotated_at) VALUES ($1, $2, now())",
    )
    .bind(device_id)
    .bind(&token_hash)
    .execute(&mut *tx)
    .await?;

    record_audit(
        &mut tx,
        Some(tenant_id),
        Some(outlet_id),
        None,
        Some("DEVICE"),
        if transferred_from.is_some() {
            "MASTER_STATION_TRANSFER"
        } else {
            "DEVICE_PAIR"
        },
        "device",
        Some(device_id),
        serde_json::json!({
            "device_code": device_code,
            "device_name": device_name,
            "hardware_bound": hardware_id_hash.is_some(),
            "transferred_from_device_id": transferred_from.as_ref().map(|(id, _)| id),
            "transferred_from_device_code": transferred_from.as_ref().map(|(_, c)| c),
        }),
        ip.as_deref(),
    )
    .await?;
    tx.commit().await?;
    record_pair_attempt(&state.db, ip_key, prefix_opt, "SUCCESS", Some(outlet_id)).await;
    if transferred_from.is_some() {
        state.notify_outlet(outlet_id, "DEVICE_REVOKED");
    }

    Ok((
        StatusCode::OK,
        Json(PairDeviceResponse {
            device_id,
            device_code,
            device_name,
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

    // Require Ed25519 Proof-of-Possession signature so stolen bearer tokens cannot impersonate a device.
    verify_device_pop(&headers, device.device_id, &device.pubkey_b64, now.timestamp())?;

    if device.status == "REVOKED" {
        return Err(AppError::forbidden(
            "DEVICE_REVOKED",
            device
                .revoked_reason
                .unwrap_or_else(|| "This Master Station has been revoked from the dashboard.".into()),
        ));
    }
    if device.status == "UNLINKED" {
        return Err(AppError::forbidden(
            "DEVICE_UNLINKED",
            "This Master Station has been unlinked.",
        ));
    }

    let mut tx = begin_admin_tx(&state.db).await?;
    sqlx::query(
        "UPDATE devices SET last_seen_at = now(), last_ip = COALESCE($2, last_ip), app_version = COALESCE($3, app_version), os_info = COALESCE($4, os_info) WHERE id = $1",
    )
    .bind(device.device_id)
    .bind(ip.as_deref())
    .bind(req.app_version.as_deref())
    .bind(req.os_info.as_deref())
    .execute(&mut *tx)
    .await?;

    // Transparently rotate opaque device token every 30 days (or immediately if client retried with previous grace token)
    let needs_rotation = device.used_previous_token
        || (now - device.rotated_at) >= chrono::Duration::days(DEVICE_TOKEN_ROTATE_DAYS);
    let new_device_token = if needs_rotation {
        let (raw, new_hash) = generate_device_token();
        let grace_until = now + chrono::Duration::minutes(DEVICE_TOKEN_GRACE_MINUTES);
        sqlx::query(
            r#"
            UPDATE device_tokens
            SET prev_token_hash = token_hash,
                prev_token_grace_until = $3,
                token_hash = $2,
                rotated_at = now()
            WHERE device_id = $1
            "#,
        )
        .bind(device.device_id)
        .bind(&new_hash)
        .bind(grace_until)
        .execute(&mut *tx)
        .await?;
        Some(raw)
    } else {
        None
    };

    let outlet = load_outlet_snapshot(&mut tx, device.outlet_id).await?;
    let license = fetch_outlet_license(&mut tx, device.outlet_id).await?.into_summary(now);
    let cursor_row: Option<(i64, i64, i64, i64)> = sqlx::query_as(
        "SELECT settings_version, staff_version, catalog_version, tables_version FROM outlet_sync_cursors WHERE outlet_id = $1",
    )
    .bind(device.outlet_id)
    .fetch_optional(&mut *tx)
    .await?;
    let sync_cursors = match cursor_row {
        Some((s, st, c, t)) => HeartbeatSyncCursors {
            settings_version: s,
            staff_version: st,
            catalog_version: c,
            tables_version: t,
        },
        None => HeartbeatSyncCursors {
            settings_version: 0,
            staff_version: 0,
            catalog_version: 0,
            tables_version: 0,
        },
    };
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

    let app_update = evaluate_app_update(
        req.app_version.as_deref(),
        &state.config.min_pos_app_version,
        &state.config.latest_pos_app_version,
    );

    Ok(Json(HeartbeatResponse {
        device_status: device.status,
        outlet,
        license,
        license_lease_jwt: lease_jwt,
        server_time_utc: now,
        app_update,
        sync_cursors,
        new_device_token,
    }))
}

pub async fn unlink_self(
    State(state): State<AppState>,
    headers: HeaderMap,
    device: DeviceAuth,
) -> AppResult<StatusCode> {
    let now = Utc::now();
    // Require Ed25519 Proof-of-Possession so a leaked bearer token alone cannot unlink a live Master Station.
    verify_device_pop(&headers, device.device_id, &device.pubkey_b64, now.timestamp())?;

    let mut tx = begin_admin_tx(&state.db).await?;
    sqlx::query("UPDATE devices SET status = 'UNLINKED', revoked_at = now(), revoked_reason = 'Self-unlinked by client PC' WHERE id = $1 AND status = 'ACTIVE'")
        .bind(device.device_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM device_tokens WHERE device_id = $1")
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
    state.notify_outlet(device.outlet_id, "DEVICE_REVOKED");
    Ok(StatusCode::NO_CONTENT)
}

/// Real-time Server-Sent Events (SSE) push channel for paired Master Stations.
/// Authenticated with Bearer DeviceAuth + Ed25519 Proof-of-Possession.
/// Clients immediately run a signed heartbeat pull when an event arrives.
pub async fn device_events(
    State(state): State<AppState>,
    headers: HeaderMap,
    device: DeviceAuth,
) -> AppResult<impl IntoResponse> {
    let now = Utc::now();
    verify_device_pop(&headers, device.device_id, &device.pubkey_b64, now.timestamp())?;
    if device.status != "ACTIVE" {
        return Err(AppError::forbidden("DEVICE_REVOKED", "Device is no longer active"));
    }

    let outlet_id = device.outlet_id;
    let rx = state.outlet_events.subscribe();

    let stream = futures_util::stream::unfold(
        (rx, false),
        move |(mut rx, sent_hello)| async move {
            if !sent_hello {
                let hello = serde_json::json!({ "type": "CONNECTED", "outlet_id": outlet_id, "ts": Utc::now().timestamp() });
                return Some((Ok::<Event, Infallible>(Event::default().data(hello.to_string())), (rx, true)));
            }
            loop {
                match rx.recv().await {
                    Ok(ev) if ev.outlet_id == outlet_id => {
                        let payload = serde_json::json!({
                            "type": ev.event_type,
                            "outlet_id": ev.outlet_id,
                            "ts": ev.ts,
                        });
                        return Some((Ok::<Event, Infallible>(Event::default().data(payload.to_string())), (rx, true)));
                    }
                    Ok(_) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        let resync = serde_json::json!({ "type": "RESYNC", "outlet_id": outlet_id, "ts": Utc::now().timestamp() });
                        return Some((Ok::<Event, Infallible>(Event::default().data(resync.to_string())), (rx, true)));
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => return None,
                }
            }
        },
    );

    let sse = Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(20))
            .text("ping"),
    );

    Ok((
        [
            ("cache-control", "no-cache"),
            ("x-accel-buffering", "no"),
        ],
        sse,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::lease::generate_ed25519_keypair_b64;
    use ed25519_dalek::{Signer, SigningKey};

    #[test]
    fn evaluates_semver_app_updates() {
        assert_eq!(evaluate_app_update(Some("0.2.0"), "0.1.0", "0.2.0").status, "OK");
        assert_eq!(evaluate_app_update(Some("0.1.5"), "0.1.0", "0.2.0").status, "RECOMMENDED");
        assert_eq!(evaluate_app_update(Some("0.0.9"), "0.1.0", "0.2.0").status, "REQUIRED");
        assert_eq!(evaluate_app_update(None, "0.1.0", "0.2.0").status, "OK");
    }

    #[test]
    fn verifies_device_pop_signature_and_rejects_replay() {
        let (priv_b64, pub_b64) = generate_ed25519_keypair_b64();
        let sk_bytes: [u8; 32] = URL_SAFE_NO_PAD.decode(&priv_b64).unwrap().try_into().unwrap();
        let sk = SigningKey::from_bytes(&sk_bytes);
        let device_id = new_id();
        let now = 1_800_000_000;

        let sig = sk.sign(format!("{now}.{device_id}").as_bytes());
        let mut headers = HeaderMap::new();
        headers.insert("x-device-timestamp", now.to_string().parse().unwrap());
        headers.insert("x-device-signature", URL_SAFE_NO_PAD.encode(sig.to_bytes()).parse().unwrap());

        assert!(verify_device_pop(&headers, device_id, &pub_b64, now + 30).is_ok());
        assert!(verify_device_pop(&headers, device_id, &pub_b64, now + 600).is_err()); // stale replay
        assert!(verify_device_pop(&headers, new_id(), &pub_b64, now).is_err()); // wrong device
        assert!(verify_device_pop(&HeaderMap::new(), device_id, &pub_b64, now).is_err()); // missing headers
    }
}
