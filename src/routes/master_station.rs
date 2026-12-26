use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::IntoResponse;
use axum::Json;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use ed25519_dalek::{Signature, Verifier};
use serde::{Deserialize, Serialize};
use std::convert::Infallible;
use std::time::Duration;
use uuid::Uuid;

use crate::auth::{extract_client_ip, generate_device_token, AdminUser, StationAuth, TenantUser};
use crate::db::{begin_admin_tx, begin_tenant_tx, record_audit};
use crate::domain::lease::verifying_key_from_b64;
use crate::domain::new_id;
use crate::domain::pairing_code::{
    code_prefix, generate_poll_secret, generate_user_code, hash_poll_secret, hash_user_code,
    mask_user_code,
};
use crate::error::{AppError, AppResult};
use crate::services::licensing::{fetch_outlet_license, issue_signed_lease, LicenseSummary};
use crate::services::station_ops::{
    approve_pairing_request_tx, check_pairing_rate_limit, fetch_station_dto, list_station_events,
    lookup_pairing_request_tx, record_pairing_attempt, record_station_event, revoke_station_tx,
    MasterStationDto, MasterStationEventDto, PairingApprovalResponse, PairingLookupResponse,
};
use crate::state::AppState;

const TOKEN_ROTATE_DAYS: i64 = 30;
const TOKEN_GRACE_MINUTES: i64 = 10;
const PAIRING_TTL_MINUTES: i64 = 10;
const PAIRING_POLL_INTERVAL_SECS: u64 = 3;

/// Public read-only server clock endpoint so drifted PCs (>5 min skew) can diagnose PoP errors.
pub async fn server_time() -> Json<serde_json::Value> {
    let now = Utc::now();
    Json(serde_json::json!({
        "server_time_utc": now,
        "server_unix": now.timestamp(),
    }))
}

#[derive(Debug, Deserialize)]
pub struct PairingInitRequest {
    pub device_pubkey_b64: String,
    pub hardware_id_hash: Option<String>,
    pub hostname: Option<String>,
    pub os_info: Option<String>,
    pub app_version: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct PairingInitResponse {
    pub request_id: Uuid,
    pub user_code: String,
    pub poll_secret: String,
    pub verify_url: String,
    pub qr_payload: String,
    pub expires_at: DateTime<Utc>,
    pub poll_interval_secs: u64,
}

#[derive(Debug, Deserialize)]
pub struct PairingPollRequest {
    pub poll_secret: String,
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
pub struct PairingPollResponse {
    pub status: &'static str, // "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub station_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub station_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pairing_generation: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub station_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server_ed25519_kid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server_ed25519_pubkey_b64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outlet: Option<OutletSnapshot>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub license: Option<LicenseSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub license_lease_jwt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server_time_utc: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
pub struct HeartbeatRequest {
    pub app_version: Option<String>,
    pub os_info: Option<String>,
    pub hostname: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct AppUpdateInfo {
    pub status: &'static str,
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
    pub station_id: Uuid,
    pub station_code: String,
    pub display_name: String,
    pub pairing_generation: i32,
    pub station_status: String,
    pub outlet: OutletSnapshot,
    pub license: LicenseSummary,
    pub license_lease_jwt: String,
    pub server_time_utc: DateTime<Utc>,
    pub app_update: AppUpdateInfo,
    pub sync_cursors: HeartbeatSyncCursors,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub new_station_token: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct LookupRequest {
    pub code: String,
    pub outlet_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct ApproveRequest {
    pub code: String,
    pub outlet_id: Uuid,
    pub display_name: Option<String>,
    #[serde(default)]
    pub replace_existing: bool,
}

#[derive(Debug, Deserialize)]
pub struct RejectRequest {
    pub code: String,
    pub reason: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RenameStationRequest {
    pub display_name: String,
}

#[derive(Debug, Serialize)]
pub struct MasterStationDetailResponse {
    pub station: MasterStationDto,
    pub events: Vec<MasterStationEventDto>,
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

fn clean_opt(raw: Option<&str>, max_len: usize) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(max_len).collect())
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

/// Verifies Ed25519 Proof-of-Possession signature on Master Station requests so stolen bearer tokens cannot impersonate it.
pub fn verify_station_pop(
    headers: &HeaderMap,
    station_id: Uuid,
    stored_pubkey_b64: &str,
    now_ts: i64,
) -> AppResult<()> {
    let ts_raw = headers
        .get("x-station-timestamp")
        .or_else(|| headers.get("x-device-timestamp"))
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .ok_or_else(|| AppError::unauthorized("STATION_POP_REQUIRED", "Missing station signature timestamp"))?;
    let sig_raw = headers
        .get("x-station-signature")
        .or_else(|| headers.get("x-device-signature"))
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .ok_or_else(|| AppError::unauthorized("STATION_POP_REQUIRED", "Missing station signature"))?;

    let ts: i64 = ts_raw
        .parse()
        .map_err(|_| AppError::unauthorized("STATION_POP_INVALID", "Invalid station signature timestamp"))?;
    if (now_ts - ts).abs() > 300 {
        return Err(AppError::unauthorized(
            "STATION_POP_EXPIRED",
            "PC clock is out of sync by more than 5 minutes. Enable automatic date & time.",
        ));
    }

    let vk = verifying_key_from_b64(stored_pubkey_b64)
        .map_err(|_| AppError::internal("stored station public key is invalid"))?;
    let sig_bytes = URL_SAFE_NO_PAD
        .decode(sig_raw)
        .map_err(|_| AppError::unauthorized("STATION_POP_INVALID", "Malformed station signature"))?;
    let sig_arr: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| AppError::unauthorized("STATION_POP_INVALID", "Invalid station signature length"))?;
    let sig = Signature::from_bytes(&sig_arr);

    let msg = format!("{ts}.{station_id}");
    vk.verify(msg.as_bytes(), &sig)
        .map_err(|_| AppError::unauthorized("STATION_POP_INVALID", "Station signature verification failed"))
}

async fn load_outlet_snapshot(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    outlet_id: Uuid,
) -> AppResult<OutletSnapshot> {
    type OutletSnapRow = (
        Uuid, Uuid, String, String, String,
        Option<String>, Option<String>, Option<String>,
        String, String, String, String, String, String, i16, i16,
    );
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

/// RFC 8628 Step 1 — Billing PC initiates pairing, receives short 6-char code + QR + private `poll_secret`.
pub async fn pairing_init(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<PairingInitRequest>,
) -> AppResult<(StatusCode, Json<PairingInitResponse>)> {
    let ip = extract_client_ip(&headers);
    let ip_key = ip.as_deref().unwrap_or("unknown");

    check_pairing_rate_limit(&state.db, "INIT", ip_key, 15, 20, 40).await?;

    if verifying_key_from_b64(&req.device_pubkey_b64).is_err() {
        record_pairing_attempt(&state.db, "INIT", ip_key, None, "BAD_PUBKEY", None).await;
        return Err(AppError::bad_request(
            "INVALID_PUBKEY",
            "Public key must be a valid base64url-encoded 32-byte Ed25519 key",
        ));
    }
    let hw_hash = validate_hardware_hash(req.hardware_id_hash.as_deref())?;
    let hostname = clean_opt(req.hostname.as_deref(), 80);
    let os_info = clean_opt(req.os_info.as_deref(), 120);
    let app_version = clean_opt(req.app_version.as_deref(), 40);

    let now = Utc::now();
    let expires_at = now + ChronoDuration::minutes(PAIRING_TTL_MINUTES);
    let poll_secret = generate_poll_secret();
    let poll_hash = hash_poll_secret(&poll_secret);
    let req_id = new_id();

    let mut user_code = generate_user_code();
    let mut inserted = false;
    for _ in 0..5 {
        let code_hash = hash_user_code(&user_code);
        let masked = mask_user_code(&user_code);
        let res = sqlx::query(
            r#"
            INSERT INTO pairing_requests
              (id, user_code_hash, user_code_masked, poll_secret_hash, device_pubkey_b64,
               hardware_id_hash, hostname, os_info, app_version, ip_address, expires_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            "#,
        )
        .bind(req_id)
        .bind(&code_hash)
        .bind(&masked)
        .bind(&poll_hash)
        .bind(req.device_pubkey_b64.trim())
        .bind(hw_hash.as_deref())
        .bind(hostname.as_deref())
        .bind(os_info.as_deref())
        .bind(app_version.as_deref())
        .bind(ip.as_deref())
        .bind(expires_at)
        .execute(&state.db)
        .await;
        match res {
            Ok(_) => {
                inserted = true;
                break;
            }
            Err(_) => {
                user_code = generate_user_code();
            }
        }
    }
    if !inserted {
        return Err(AppError::internal("failed to allocate unique pairing code"));
    }

    let prefix = code_prefix(&user_code);
    record_pairing_attempt(&state.db, "INIT", ip_key, Some(&prefix), "SUCCESS", None).await;

    let web_base = state
        .config
        .cors_origins
        .first()
        .map(String::as_str)
        .unwrap_or("https://app.rasava.in")
        .trim_end_matches('/');
    let verify_url = format!("{web_base}/#/link?code={user_code}");
    let qr_payload = verify_url.clone();

    Ok((
        StatusCode::CREATED,
        Json(PairingInitResponse {
            request_id: req_id,
            user_code,
            poll_secret,
            verify_url,
            qr_payload,
            expires_at,
            poll_interval_secs: PAIRING_POLL_INTERVAL_SECS,
        }),
    ))
}

/// RFC 8628 Step 2 — Billing PC polls with its private `poll_secret`.
/// When `APPROVED`, atomically updates the outlet's **permanent** `outlet_master_stations` row
/// (same `station_id` & `station_code`, increments `pairing_generation`) and returns one-time credentials.
pub async fn pairing_poll(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<PairingPollRequest>,
) -> AppResult<Json<PairingPollResponse>> {
    let ip = extract_client_ip(&headers);
    let poll_raw = req.poll_secret.trim();
    if poll_raw.is_empty() {
        return Err(AppError::bad_request("MISSING_POLL_SECRET", "poll_secret is required"));
    }
    let poll_hash = hash_poll_secret(poll_raw);
    let now = Utc::now();

    let mut tx = begin_admin_tx(&state.db).await?;
    type PollRow = (
        Uuid,
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<Uuid>,
        Option<Uuid>,
        Option<Uuid>,
        Option<bool>,
        Option<String>,
        DateTime<Utc>,
    );
    let row: Option<PollRow> = sqlx::query_as(
        r#"
        SELECT
          id, status::text, device_pubkey_b64, hardware_id_hash, hostname, os_info, app_version,
          approved_tenant_id, approved_outlet_id, approved_by, is_same_hardware, rejected_reason, expires_at
        FROM pairing_requests
        WHERE poll_secret_hash = $1
        FOR UPDATE
        "#,
    )
    .bind(&poll_hash)
    .fetch_optional(&mut *tx)
    .await?;

    let Some((
        req_id,
        status_text,
        pubkey_b64,
        hw_hash,
        hostname,
        os_info,
        app_version,
        approved_tenant_id,
        approved_outlet_id,
        approved_by,
        is_same_hw,
        rejected_reason,
        expires_at,
    )) = row
    else {
        return Err(AppError::not_found("PAIRING_NOT_FOUND", "Pairing session not found."));
    };

    if status_text == "CONSUMED" {
        return Err(AppError::conflict("PAIRING_ALREADY_CONSUMED", "Pairing session already completed."));
    }
    if status_text == "REJECTED" {
        tx.commit().await?;
        return Ok(Json(PairingPollResponse {
            status: "REJECTED",
            reason: rejected_reason.or_else(|| Some("Pairing was rejected from Rasava Cloud.".into())),
            station_id: None,
            station_code: None,
            display_name: None,
            pairing_generation: None,
            station_token: None,
            server_ed25519_kid: None,
            server_ed25519_pubkey_b64: None,
            outlet: None,
            license: None,
            license_lease_jwt: None,
            server_time_utc: None,
        }));
    }
    if status_text == "EXPIRED" || expires_at <= now {
        if status_text != "EXPIRED" {
            sqlx::query("UPDATE pairing_requests SET status = 'EXPIRED' WHERE id = $1")
                .bind(req_id)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
        }
        return Ok(Json(PairingPollResponse {
            status: "EXPIRED",
            reason: Some("Pairing code expired. Generate a new code.".into()),
            station_id: None,
            station_code: None,
            display_name: None,
            pairing_generation: None,
            station_token: None,
            server_ed25519_kid: None,
            server_ed25519_pubkey_b64: None,
            outlet: None,
            license: None,
            license_lease_jwt: None,
            server_time_utc: None,
        }));
    }
    if status_text == "PENDING" {
        tx.commit().await?;
        return Ok(Json(PairingPollResponse {
            status: "PENDING",
            reason: None,
            station_id: None,
            station_code: None,
            display_name: None,
            pairing_generation: None,
            station_token: None,
            server_ed25519_kid: None,
            server_ed25519_pubkey_b64: None,
            outlet: None,
            license: None,
            license_lease_jwt: None,
            server_time_utc: None,
        }));
    }

    // APPROVED -> atomically activate/reconnect the outlet's PERMANENT Master Station identity!
    let (Some(tenant_id), Some(outlet_id)) = (approved_tenant_id, approved_outlet_id) else {
        return Err(AppError::internal("approved pairing request missing outlet_id"));
    };

    let _lic_lock: (Uuid,) = sqlx::query_as("SELECT id FROM outlet_licenses WHERE outlet_id = $1 FOR UPDATE")
        .bind(outlet_id)
        .fetch_one(&mut *tx)
        .await?;

    let station: (Uuid, String, String, String, i32, Option<String>, Option<String>) = sqlx::query_as(
        r#"
        SELECT id, station_code, display_name, status::text, pairing_generation, hardware_id_hash, last_hardware_id_hash
        FROM outlet_master_stations
        WHERE outlet_id = $1
        FOR UPDATE
        "#,
    )
    .bind(outlet_id)
    .fetch_one(&mut *tx)
    .await?;
    let (station_id, station_code, display_name, prev_status, prev_gen, curr_hw, last_hw) = station;

    // Guard against reusing an Ed25519 public key currently active on another outlet
    let conflict_key: Option<(Uuid,)> = sqlx::query_as(
        "SELECT id FROM outlet_master_stations WHERE device_pubkey_b64 = $1 AND status = 'ACTIVE' AND id <> $2",
    )
    .bind(&pubkey_b64)
    .bind(station_id)
    .fetch_optional(&mut *tx)
    .await?;
    if conflict_key.is_some() {
        return Err(AppError::conflict(
            "STATION_KEY_ALREADY_ACTIVE",
            "This PC's key is already linked to another outlet.",
        ));
    }

    let next_gen = prev_gen + 1;
    let known_hw = curr_hw.or(last_hw);
    let same_hw = is_same_hw.unwrap_or_else(|| {
        known_hw.is_some() && hw_hash.is_some() && known_hw.as_deref() == hw_hash.as_deref()
    });
    let had_prior = prev_gen > 0 || known_hw.is_some();
    let event_type = if !had_prior {
        "PAIRED"
    } else if same_hw {
        "RECONNECTED_SAME_PC"
    } else {
        "HARDWARE_REPLACED"
    };

    sqlx::query(
        r#"
        UPDATE outlet_master_stations
        SET status = 'ACTIVE',
            pairing_generation = $2,
            device_pubkey_b64 = $3,
            hardware_id_hash = $4,
            last_hardware_id_hash = COALESCE($4, last_hardware_id_hash),
            hostname = $5,
            os_info = $6,
            app_version = $7,
            last_ip = $8,
            last_seen_at = now(),
            paired_at = now(),
            revoked_at = NULL,
            revoked_reason = NULL
        WHERE id = $1
        "#,
    )
    .bind(station_id)
    .bind(next_gen)
    .bind(&pubkey_b64)
    .bind(hw_hash.as_deref())
    .bind(hostname.as_deref())
    .bind(os_info.as_deref())
    .bind(app_version.as_deref())
    .bind(ip.as_deref())
    .execute(&mut *tx)
    .await?;

    // Bump license_version when replacing an existing active PC so stale leases are invalidated
    if prev_status == "ACTIVE" {
        sqlx::query("UPDATE outlet_licenses SET license_version = license_version + 1 WHERE outlet_id = $1")
            .bind(outlet_id)
            .execute(&mut *tx)
            .await?;
    }

    let (station_token, token_hash) = generate_device_token();
    sqlx::query(
        r#"
        INSERT INTO master_station_tokens (station_id, token_hash, prev_token_hash, prev_token_grace_until, rotated_at)
        VALUES ($1, $2, NULL, NULL, now())
        ON CONFLICT (station_id) DO UPDATE SET
          token_hash = EXCLUDED.token_hash,
          prev_token_hash = NULL,
          prev_token_grace_until = NULL,
          rotated_at = now()
        "#,
    )
    .bind(station_id)
    .bind(&token_hash)
    .execute(&mut *tx)
    .await?;

    sqlx::query("UPDATE pairing_requests SET status = 'CONSUMED', consumed_at = now() WHERE id = $1")
        .bind(req_id)
        .execute(&mut *tx)
        .await?;

    record_station_event(
        &mut tx,
        tenant_id,
        outlet_id,
        station_id,
        event_type,
        next_gen,
        hostname.as_deref(),
        hw_hash.as_deref(),
        ip.as_deref(),
        approved_by,
        Some("STATION"),
        Some(if prev_status == "ACTIVE" {
            "Replaced previous active PC"
        } else if same_hw {
            "Reconnected same physical PC"
        } else {
            "Linked Master Billing Station"
        }),
    )
    .await?;

    record_audit(
        &mut tx,
        Some(tenant_id),
        Some(outlet_id),
        approved_by,
        Some("STATION"),
        event_type,
        "master_station",
        Some(station_id),
        serde_json::json!({
            "station_code": station_code,
            "pairing_generation": next_gen,
            "is_same_hardware": same_hw,
            "hostname": hostname,
        }),
        ip.as_deref(),
    )
    .await?;

    let outlet = load_outlet_snapshot(&mut tx, outlet_id).await?;
    let license = fetch_outlet_license(&mut tx, outlet_id).await?.into_summary(now);
    let lease_jwt = issue_signed_lease(
        &state.config,
        station_id,
        &station_code,
        next_gen,
        tenant_id,
        outlet_id,
        &license,
        now,
    )?;

    tx.commit().await?;
    if prev_status == "ACTIVE" {
        state.notify_outlet(outlet_id, "STATION_REVOKED");
    }

    Ok(Json(PairingPollResponse {
        status: "APPROVED",
        reason: None,
        station_id: Some(station_id),
        station_code: Some(station_code),
        display_name: Some(display_name),
        pairing_generation: Some(next_gen),
        station_token: Some(station_token),
        server_ed25519_kid: Some(state.config.license_signing_kid.clone()),
        server_ed25519_pubkey_b64: Some(state.config.license_public_key_b64.clone()),
        outlet: Some(outlet),
        license: Some(license),
        license_lease_jwt: Some(lease_jwt),
        server_time_utc: Some(now),
    }))
}

pub async fn heartbeat(
    State(state): State<AppState>,
    headers: HeaderMap,
    station: StationAuth,
    Json(req): Json<HeartbeatRequest>,
) -> AppResult<Json<HeartbeatResponse>> {
    let ip = extract_client_ip(&headers);
    let now = Utc::now();

    verify_station_pop(&headers, station.station_id, &station.pubkey_b64, now.timestamp())?;

    if station.status != "ACTIVE" {
        return Err(AppError::forbidden(
            "STATION_REVOKED",
            station
                .revoked_reason
                .unwrap_or_else(|| "This Master Station has been revoked from the dashboard.".into()),
        ));
    }

    let mut tx = begin_admin_tx(&state.db).await?;
    let display_name: String = sqlx::query_scalar(
        r#"
        UPDATE outlet_master_stations
        SET last_seen_at = now(),
            last_ip = COALESCE($2, last_ip),
            app_version = COALESCE($3, app_version),
            os_info = COALESCE($4, os_info),
            hostname = COALESCE($5, hostname)
        WHERE id = $1
        RETURNING display_name
        "#,
    )
    .bind(station.station_id)
    .bind(ip.as_deref())
    .bind(clean_opt(req.app_version.as_deref(), 40))
    .bind(clean_opt(req.os_info.as_deref(), 120))
    .bind(clean_opt(req.hostname.as_deref(), 80))
    .fetch_one(&mut *tx)
    .await?;

    let needs_rotation = station.used_previous_token
        || (now - station.rotated_at) >= ChronoDuration::days(TOKEN_ROTATE_DAYS);
    let new_station_token = if needs_rotation {
        let (raw, new_hash) = generate_device_token();
        let grace_until = now + ChronoDuration::minutes(TOKEN_GRACE_MINUTES);
        sqlx::query(
            r#"
            UPDATE master_station_tokens
            SET prev_token_hash = token_hash,
                prev_token_grace_until = $3,
                token_hash = $2,
                rotated_at = now()
            WHERE station_id = $1
            "#,
        )
        .bind(station.station_id)
        .bind(&new_hash)
        .bind(grace_until)
        .execute(&mut *tx)
        .await?;
        Some(raw)
    } else {
        None
    };

    let outlet = load_outlet_snapshot(&mut tx, station.outlet_id).await?;
    let license = fetch_outlet_license(&mut tx, station.outlet_id).await?.into_summary(now);
    let cursor_row: Option<(i64, i64, i64, i64)> = sqlx::query_as(
        "SELECT settings_version, staff_version, catalog_version, tables_version FROM outlet_sync_cursors WHERE outlet_id = $1",
    )
    .bind(station.outlet_id)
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
        station.station_id,
        &station.station_code,
        station.pairing_generation,
        station.tenant_id,
        station.outlet_id,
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
        station_id: station.station_id,
        station_code: station.station_code,
        display_name,
        pairing_generation: station.pairing_generation,
        station_status: station.status,
        outlet,
        license,
        license_lease_jwt: lease_jwt,
        server_time_utc: now,
        app_update,
        sync_cursors,
        new_station_token,
    }))
}

pub async fn unlink_self(
    State(state): State<AppState>,
    headers: HeaderMap,
    station: StationAuth,
) -> AppResult<StatusCode> {
    let now = Utc::now();
    verify_station_pop(&headers, station.station_id, &station.pubkey_b64, now.timestamp())?;

    let ip = extract_client_ip(&headers);
    let mut tx = begin_admin_tx(&state.db).await?;
    let hw_host: Option<(Option<String>, Option<String>)> = sqlx::query_as(
        r#"
        UPDATE outlet_master_stations
        SET status = 'UNPAIRED',
            last_hardware_id_hash = COALESCE(hardware_id_hash, last_hardware_id_hash),
            hardware_id_hash = NULL,
            device_pubkey_b64 = NULL,
            revoked_at = now(),
            revoked_reason = 'Self-unlinked by billing PC'
        WHERE id = $1 AND status = 'ACTIVE'
        RETURNING last_hardware_id_hash, hostname
        "#,
    )
    .bind(station.station_id)
    .fetch_optional(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM master_station_tokens WHERE station_id = $1")
        .bind(station.station_id)
        .execute(&mut *tx)
        .await?;

    if let Some((hw, host)) = hw_host {
        record_station_event(
            &mut tx,
            station.tenant_id,
            station.outlet_id,
            station.station_id,
            "UNLINKED",
            station.pairing_generation,
            host.as_deref(),
            hw.as_deref(),
            ip.as_deref(),
            None,
            Some("STATION"),
            Some("Self-unlinked by billing PC"),
        )
        .await?;
    }
    record_audit(
        &mut tx,
        Some(station.tenant_id),
        Some(station.outlet_id),
        None,
        Some("STATION"),
        "STATION_SELF_UNLINK",
        "master_station",
        Some(station.station_id),
        serde_json::json!({ "station_code": station.station_code }),
        ip.as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(station.outlet_id, "STATION_REVOKED");
    Ok(StatusCode::NO_CONTENT)
}

pub async fn station_events(
    State(state): State<AppState>,
    headers: HeaderMap,
    station: StationAuth,
) -> AppResult<impl IntoResponse> {
    let now = Utc::now();
    verify_station_pop(&headers, station.station_id, &station.pubkey_b64, now.timestamp())?;
    if station.status != "ACTIVE" {
        return Err(AppError::forbidden("STATION_REVOKED", "Master Station is no longer active"));
    }

    let outlet_id = station.outlet_id;
    let rx = state.outlet_events.subscribe();

    let stream = futures_util::stream::unfold(
        (rx, false),
        move |(mut rx, sent_hello)| async move {
            if !sent_hello {
                let hello = serde_json::json!({
                    "type": "CONNECTED",
                    "outlet_id": outlet_id,
                    "ts": Utc::now().timestamp(),
                });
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
                        let resync = serde_json::json!({
                            "type": "RESYNC",
                            "outlet_id": outlet_id,
                            "ts": Utc::now().timestamp(),
                        });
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
    Ok(([("cache-control", "no-cache"), ("x-accel-buffering", "no")], sse))
}

// =====================================================================
// Web Dashboard Endpoints (Owner/Manager + Platform Admin)
// =====================================================================

pub async fn get_outlet_station(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<MasterStationDetailResponse>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let station = fetch_station_dto(&mut tx, outlet_id).await?;
    let events = list_station_events(&mut tx, outlet_id, 100).await?;
    tx.commit().await?;
    Ok(Json(MasterStationDetailResponse { station, events }))
}

pub async fn rename_outlet_station(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<RenameStationRequest>,
) -> AppResult<Json<MasterStationDto>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let name = req.display_name.trim();
    if name.chars().count() < 2 || name.chars().count() > 80 {
        return Err(AppError::bad_request("INVALID_NAME", "Counter name must be 2–80 characters."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let (station_id, generation): (Uuid, i32) = sqlx::query_as(
        "UPDATE outlet_master_stations SET display_name = $2 WHERE outlet_id = $1 RETURNING id, pairing_generation",
    )
    .bind(outlet_id)
    .bind(name)
    .fetch_one(&mut *tx)
    .await?;
    record_station_event(
        &mut tx,
        user.tenant_id,
        outlet_id,
        station_id,
        "RENAMED",
        generation,
        None,
        None,
        extract_client_ip(&headers).as_deref(),
        Some(user.user_id),
        Some(user.role.as_str()),
        Some(name),
    )
    .await?;
    let dto = fetch_station_dto(&mut tx, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "STATION_UPDATED");
    Ok(Json(dto))
}

pub async fn revoke_outlet_station(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    revoke_station_tx(
        &mut tx,
        outlet_id,
        user.user_id,
        user.role.as_str(),
        "Revoked from Owner Dashboard",
        "STATION_REVOKE",
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "STATION_REVOKED");
    Ok(StatusCode::NO_CONTENT)
}

pub async fn lookup_pairing_code(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Json(req): Json<LookupRequest>,
) -> AppResult<Json<PairingLookupResponse>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let ip = extract_client_ip(&headers);
    let ip_key = ip.as_deref().unwrap_or("unknown");
    check_pairing_rate_limit(&state.db, "LOOKUP", ip_key, 15, 20, 60).await?;

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let result = lookup_pairing_request_tx(&mut tx, &req.code, req.outlet_id).await;
    match result {
        Ok((resp, prefix)) => {
            tx.commit().await?;
            record_pairing_attempt(&state.db, "LOOKUP", ip_key, prefix.as_deref(), "SUCCESS", req.outlet_id).await;
            Ok(Json(resp))
        }
        Err(err) => {
            drop(tx);
            let prefix = code_prefix(&req.code);
            let p_opt = if prefix.is_empty() { None } else { Some(prefix.as_str()) };
            record_pairing_attempt(&state.db, "LOOKUP", ip_key, p_opt, err.code, req.outlet_id).await;
            Err(err)
        }
    }
}

pub async fn approve_pairing_code(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Json(req): Json<ApproveRequest>,
) -> AppResult<Json<PairingApprovalResponse>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let ip = extract_client_ip(&headers);
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let resp = approve_pairing_request_tx(
        &mut tx,
        &req.code,
        user.tenant_id,
        req.outlet_id,
        user.user_id,
        user.role.as_str(),
        req.display_name.as_deref(),
        req.replace_existing,
        ip.as_deref(),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(resp))
}

pub async fn reject_pairing_code(
    State(state): State<AppState>,
    user: TenantUser,
    Json(req): Json<RejectRequest>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let hash = hash_user_code(&req.code);
    sqlx::query(
        "UPDATE pairing_requests SET status = 'REJECTED', rejected_reason = COALESCE($2, 'Rejected by owner') WHERE user_code_hash = $1 AND status = 'PENDING'",
    )
    .bind(&hash)
    .bind(clean_opt(req.reason.as_deref(), 200))
    .execute(&state.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

// Admin endpoints
pub async fn admin_get_station(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<MasterStationDetailResponse>> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let station = fetch_station_dto(&mut tx, outlet_id).await?;
    let events = list_station_events(&mut tx, outlet_id, 100).await?;
    tx.commit().await?;
    Ok(Json(MasterStationDetailResponse { station, events }))
}

pub async fn admin_approve_pairing(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<ApproveRequest>,
) -> AppResult<Json<PairingApprovalResponse>> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let tenant_id: Uuid = sqlx::query_scalar("SELECT tenant_id FROM outlets WHERE id = $1")
        .bind(outlet_id)
        .fetch_one(&mut *tx)
        .await?;
    let resp = approve_pairing_request_tx(
        &mut tx,
        &req.code,
        tenant_id,
        outlet_id,
        admin.0.user_id,
        admin.0.role.as_str(),
        req.display_name.as_deref(),
        req.replace_existing,
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(resp))
}

pub async fn admin_lookup_pairing(
    State(state): State<AppState>,
    _admin: AdminUser,
    Json(req): Json<LookupRequest>,
) -> AppResult<Json<PairingLookupResponse>> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let (resp, _) = lookup_pairing_request_tx(&mut tx, &req.code, req.outlet_id).await?;
    tx.commit().await?;
    Ok(Json(resp))
}

pub async fn admin_revoke_station(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let mut tx = begin_admin_tx(&state.db).await?;
    revoke_station_tx(
        &mut tx,
        outlet_id,
        admin.0.user_id,
        admin.0.role.as_str(),
        "Revoked by platform admin",
        "ADMIN_STATION_REVOKE",
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "STATION_REVOKED");
    Ok(StatusCode::NO_CONTENT)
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
    fn verifies_station_pop_signature_and_rejects_replay() {
        let (priv_b64, pub_b64) = generate_ed25519_keypair_b64();
        let sk_bytes: [u8; 32] = URL_SAFE_NO_PAD.decode(&priv_b64).unwrap().try_into().unwrap();
        let sk = SigningKey::from_bytes(&sk_bytes);
        let station_id = new_id();
        let now = 1_800_000_000;

        let sig = sk.sign(format!("{now}.{station_id}").as_bytes());
        let mut headers = HeaderMap::new();
        headers.insert("x-station-timestamp", now.to_string().parse().unwrap());
        headers.insert("x-station-signature", URL_SAFE_NO_PAD.encode(sig.to_bytes()).parse().unwrap());

        assert!(verify_station_pop(&headers, station_id, &pub_b64, now + 30).is_ok());
        assert!(verify_station_pop(&headers, station_id, &pub_b64, now + 600).is_err());
        assert!(verify_station_pop(&headers, new_id(), &pub_b64, now).is_err());
        assert!(verify_station_pop(&HeaderMap::new(), station_id, &pub_b64, now).is_err());
    }
}
