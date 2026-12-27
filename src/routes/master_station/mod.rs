mod dashboard;
mod heartbeat;
mod pairing;

pub use dashboard::{
    admin_approve_pairing, admin_get_station, admin_lookup_pairing, admin_revoke_station,
    approve_pairing_code, get_outlet_station, lookup_pairing_code, reject_pairing_code,
    rename_outlet_station, revoke_outlet_station,
};
pub use heartbeat::{heartbeat, station_events, unlink_self};
pub use pairing::{pairing_cancel, pairing_init, pairing_poll};

use axum::http::HeaderMap;
use axum::Json;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::{DateTime, Utc};
use ed25519_dalek::{Signature, Verifier};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::domain::lease::verifying_key_from_b64;
use crate::error::{AppError, AppResult};
use crate::services::licensing::LicenseSummary;
use crate::services::station_ops::{MasterStationDto, MasterStationEventDto};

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
        "protocol_version": crate::protocol::PROTOCOL_VERSION,
        "min_protocol_version": crate::protocol::MIN_SUPPORTED_PROTOCOL_VERSION,
        "capabilities": crate::protocol::SERVER_CAPABILITIES,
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
    pub fiscal_year_start_month: i16,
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
    pub station_status: String,
    pub outlet: OutletSnapshot,
    pub license: LicenseSummary,
    pub license_lease_jwt: String,
    pub server_time_utc: DateTime<Utc>,
    pub protocol_version: u32,
    pub min_protocol_version: u32,
    pub capabilities: Vec<&'static str>,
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
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .ok_or_else(|| AppError::unauthorized("STATION_POP_REQUIRED", "Missing station signature timestamp"))?;
    let sig_raw = headers
        .get("x-station-signature")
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
          timezone, fiscal_year_start_month, day_cutoff_hour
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
        fiscal_year_start_month: row.14,
        day_cutoff_hour: row.15,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::lease::generate_ed25519_keypair_b64;
    use crate::domain::new_id;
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
