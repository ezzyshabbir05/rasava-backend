pub mod permissions;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::HeaderMap;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::{DateTime, Utc};
use rand::RngCore;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::db::begin_admin_tx;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// Generates a cryptographically strong opaque token (256-bit base64url).
pub fn generate_opaque_token() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Hashes an opaque token with SHA-256 hex for safe database storage/lookup.
pub fn hash_token(token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(token.as_bytes());
    hex::encode(hasher.finalize())
}

/// Generates a rotating Master Billing Station bearer token and its SHA-256 hash.
pub fn generate_device_token() -> (String, String) {
    let raw = format!("rms_{}", generate_opaque_token());
    let hash = hash_token(&raw);
    (raw, hash)
}

pub fn extract_bearer(headers: &HeaderMap) -> Option<&str> {
    let raw = headers.get(axum::http::header::AUTHORIZATION)?.to_str().ok()?;
    raw.strip_prefix("Bearer ").map(str::trim)
}

pub fn extract_client_ip(headers: &HeaderMap) -> Option<String> {
    if let Some(real) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let ip = real.trim();
        if !ip.is_empty() {
            return Some(ip.to_string());
        }
    }
    if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        return xff
            .split(',')
            .next_back()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
    }
    None
}

/// Paired Master Billing Station extracted from opaque DB-backed rotating bearer token (`master_station_tokens`).
#[derive(Debug, Clone)]
pub struct StationAuth {
    pub station_id: Uuid,
    pub station_code: String,
    pub tenant_id: Uuid,
    pub outlet_id: Uuid,
    pub status: String,
    pub pubkey_b64: String,
    pub rotated_at: DateTime<Utc>,
    pub used_previous_token: bool,
}

impl StationAuth {
    pub fn require_active(&self) -> AppResult<()> {
        if self.status != "ACTIVE" {
            return Err(AppError::forbidden(
                "STATION_REVOKED",
                "This device is no longer active.",
            ));
        }
        Ok(())
    }
}

impl FromRequestParts<AppState> for StationAuth {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> AppResult<Self> {
        let token = extract_bearer(&parts.headers).ok_or_else(|| {
            AppError::unauthorized("MISSING_STATION_TOKEN", "Missing station Bearer token")
        })?;
        let tok_hash = hash_token(token);

        #[derive(sqlx::FromRow)]
        struct StationAuthRow {
            id: Uuid,
            station_code: String,
            tenant_id: Uuid,
            outlet_id: Uuid,
            status: String,
            device_pubkey_b64: Option<String>,
            rotated_at: DateTime<Utc>,
            used_prev: bool,
        }

        let mut tx = begin_admin_tx(&state.db).await?;
        let row = sqlx::query_as::<_, StationAuthRow>(
            r#"
            SELECT
              s.id, s.station_code, s.tenant_id, s.outlet_id,
              s.status::text AS status, s.device_pubkey_b64, st.rotated_at,
              COALESCE(st.prev_token_hash = $1, FALSE) AS used_prev
            FROM master_station_tokens st
            JOIN outlet_master_stations s ON s.id = st.station_id
            WHERE st.token_hash = $1
               OR (st.prev_token_hash = $1 AND st.prev_token_grace_until > now())
            "#,
        )
        .bind(&tok_hash)
        .fetch_optional(&mut *tx)
        .await?;

        let Some(r) = row else {
            return Err(AppError::unauthorized(
                "INVALID_STATION_TOKEN",
                "Station credentials are invalid or have been replaced.",
            ));
        };
        let Some(pubkey_b64) = r.device_pubkey_b64 else {
            return Err(AppError::forbidden(
                "STATION_REVOKED",
                "This device is no longer active.",
            ));
        };

        if !r.used_prev {
            let _ = sqlx::query(
                "UPDATE master_station_tokens SET prev_token_hash = NULL, prev_token_grace_until = NULL WHERE station_id = $1 AND prev_token_hash IS NOT NULL",
            )
            .bind(r.id)
            .execute(&mut *tx)
            .await;
        }
        tx.commit().await?;

        Ok(Self {
            station_id: r.id,
            station_code: r.station_code,
            tenant_id: r.tenant_id,
            outlet_id: r.outlet_id,
            status: r.status,
            pubkey_b64,
            rotated_at: r.rotated_at,
            used_previous_token: r.used_prev,
        })
    }
}
