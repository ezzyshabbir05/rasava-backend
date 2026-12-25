use argon2::password_hash::rand_core::OsRng;
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::HeaderMap;
use axum_extra::extract::cookie::{Cookie, SameSite};
use chrono::{Duration, Utc};
use jsonwebtoken::{decode, encode, DecodingKey, EncodingKey, Header, Validation};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::config::AppConfig;
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use crate::domain::{DeviceRole, UserRole};

pub const REFRESH_COOKIE: &str = "rasava_rt";

pub fn hash_password(plain: &str) -> AppResult<String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(plain.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| AppError::internal(format!("argon2 hash failed: {e}")))
}

pub fn verify_password(plain: &str, phc_hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(phc_hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(plain.as_bytes(), &parsed)
        .is_ok()
}

pub fn generate_opaque_token() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

pub fn hash_token(raw: &str) -> String {
    let mut h = Sha256::new();
    h.update(raw.as_bytes());
    hex::encode(h.finalize())
}

pub fn hash_json_payload(val: &serde_json::Value) -> String {
    let s = serde_json::to_string(val).unwrap_or_default();
    hash_token(&s)
}

pub fn parse_user_role(s: &str) -> UserRole {
    match s {
        "SUPER_ADMIN" => UserRole::SuperAdmin,
        "SUPPORT_ADMIN" => UserRole::SupportAdmin,
        "TENANT_OWNER" => UserRole::TenantOwner,
        "TENANT_MANAGER" => UserRole::TenantManager,
        "OUTLET_MANAGER" => UserRole::OutletManager,
        _ => UserRole::Cashier,
    }
}

pub fn parse_device_role(s: &str) -> DeviceRole {
    match s {
        "SECONDARY_PC" => DeviceRole::SecondaryPc,
        "CAPTAIN" => DeviceRole::Captain,
        "KDS" => DeviceRole::Kds,
        _ => DeviceRole::MasterPc,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccessClaims {
    pub sub: Uuid,
    pub tid: Option<Uuid>,
    pub role: String,
    pub typ: String, // "ACCESS"
    pub iss: String,
    pub iat: i64,
    pub exp: i64,
}

pub fn sign_access_token(
    config: &AppConfig,
    user_id: Uuid,
    tenant_id: Option<Uuid>,
    role: UserRole,
) -> AppResult<String> {
    let now = Utc::now();
    let exp = now + Duration::seconds(config.jwt_access_ttl_secs);
    let claims = AccessClaims {
        sub: user_id,
        tid: tenant_id,
        role: role.as_str().to_string(),
        typ: "ACCESS".to_string(),
        iss: config.public_api_url.clone(),
        iat: now.timestamp(),
        exp: exp.timestamp(),
    };
    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(config.jwt_secret.as_bytes()),
    )
    .map_err(|e| AppError::internal(format!("jwt sign failed: {e}")))
}

/// Issues a fresh opaque 256-bit device bearer token (`rdt_<hex>`).
/// Only its SHA-256 hash is ever persisted in PostgreSQL `device_tokens`.
pub fn generate_device_token() -> (String, String) {
    let raw = format!("rdt_{}", generate_opaque_token());
    let hash = hash_token(&raw);
    (raw, hash)
}

pub fn build_refresh_cookie(
    config: &AppConfig,
    raw_token: String,
    clear: bool,
) -> Cookie<'static> {
    let mut b = Cookie::build((REFRESH_COOKIE, if clear { String::new() } else { raw_token }))
        .path("/api/v1/auth")
        .http_only(true)
        .secure(config.cookie_secure)
        .same_site(SameSite::Lax);

    if let Some(ref domain) = config.cookie_domain {
        b = b.domain(domain.clone());
    }
    if clear {
        b = b.max_age(time::Duration::seconds(0));
    } else {
        b = b.max_age(time::Duration::days(config.refresh_ttl_days));
    }
    b.build()
}

pub fn extract_bearer(headers: &HeaderMap) -> Option<&str> {
    let raw = headers.get(axum::http::header::AUTHORIZATION)?.to_str().ok()?;
    raw.strip_prefix("Bearer ").map(str::trim)
}

pub fn extract_client_ip(headers: &HeaderMap) -> Option<String> {
    // Prefer proxy-overwritten X-Real-IP (set by Caddy `header_up X-Real-IP {remote_host}`)
    // so clients cannot spoof X-Forwarded-For to bypass pairing rate limits.
    if let Some(real) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let ip = real.trim();
        if !ip.is_empty() {
            return Some(ip.to_string());
        }
    }
    if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        return xff.split(',').next_back().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    }
    None
}

pub fn extract_idempotency_key(headers: &HeaderMap) -> Option<String> {
    headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .map(str::to_string)
}

/// Authenticated user extracted from `Authorization: Bearer <jwt>`.
#[derive(Debug, Clone)]
pub struct AuthUser {
    pub user_id: Uuid,
    pub tenant_id: Option<Uuid>,
    pub role: UserRole,
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> AppResult<Self> {
        let token = extract_bearer(&parts.headers)
            .ok_or_else(|| AppError::unauthorized("MISSING_TOKEN", "Missing Bearer access token"))?;

        let mut validation = Validation::default();
        validation.set_issuer(&[&state.config.public_api_url]);
        let decoded = decode::<AccessClaims>(
            token,
            &DecodingKey::from_secret(state.config.jwt_secret.as_bytes()),
            &validation,
        )
        .map_err(|_| AppError::unauthorized("INVALID_TOKEN", "Access token is invalid or expired"))?;

        if decoded.claims.typ != "ACCESS" {
            return Err(AppError::unauthorized("INVALID_TOKEN_TYPE", "Invalid token type"));
        }

        // Lightweight indexed DB check so disabled users/tenants or role changes take effect immediately.
        let active_row: Option<(bool, String, Option<Uuid>, bool)> = sqlx::query_as(
            r#"
            SELECT u.is_active, u.role::text, u.tenant_id, COALESCE(t.is_active, TRUE)
            FROM users u
            LEFT JOIN tenants t ON t.id = u.tenant_id
            WHERE u.id = $1
            "#,
        )
        .bind(decoded.claims.sub)
        .fetch_optional(&state.db)
        .await?;

        let Some((user_active, db_role, db_tenant_id, tenant_active)) = active_row else {
            return Err(AppError::unauthorized("USER_NOT_FOUND", "Account no longer exists"));
        };
        if !user_active {
            return Err(AppError::forbidden("ACCOUNT_DISABLED", "This account has been disabled"));
        }
        if !tenant_active {
            return Err(AppError::forbidden("TENANT_DISABLED", "This restaurant account has been disabled"));
        }
        if db_role != decoded.claims.role || db_tenant_id != decoded.claims.tid {
            return Err(AppError::unauthorized("TOKEN_STALE", "Account permissions changed. Please sign in again."));
        }

        Ok(Self {
            user_id: decoded.claims.sub,
            tenant_id: db_tenant_id,
            role: parse_user_role(&db_role),
        })
    }
}

/// Platform Admin (`SUPER_ADMIN` or `SUPPORT_ADMIN`) extractor.
#[derive(Debug, Clone)]
pub struct AdminUser(pub AuthUser);

impl FromRequestParts<AppState> for AdminUser {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> AppResult<Self> {
        let user = AuthUser::from_request_parts(parts, state).await?;
        if !user.role.is_platform_admin() {
            return Err(AppError::forbidden(
                "ADMIN_REQUIRED",
                "Platform administrator access is required",
            ));
        }
        Ok(Self(user))
    }
}

/// Tenant user extractor guaranteeing `tenant_id` is present.
#[derive(Debug, Clone)]
pub struct TenantUser {
    pub user_id: Uuid,
    pub tenant_id: Uuid,
    pub role: UserRole,
}

impl FromRequestParts<AppState> for TenantUser {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> AppResult<Self> {
        let user = AuthUser::from_request_parts(parts, state).await?;
        let tenant_id = user.tenant_id.ok_or_else(|| {
            AppError::forbidden("TENANT_USER_REQUIRED", "This endpoint requires a restaurant account")
        })?;
        Ok(Self {
            user_id: user.user_id,
            tenant_id,
            role: user.role,
        })
    }
}

/// Paired POS Device extracted from opaque DB-backed rotating bearer token (`device_tokens`).
#[derive(Debug, Clone)]
pub struct DeviceAuth {
    pub device_id: Uuid,
    pub tenant_id: Uuid,
    pub outlet_id: Uuid,
    pub role: DeviceRole,
    pub status: String,
    pub revoked_reason: Option<String>,
    pub pubkey_b64: String,
    pub rotated_at: chrono::DateTime<Utc>,
    pub used_previous_token: bool,
}

impl FromRequestParts<AppState> for DeviceAuth {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> AppResult<Self> {
        let token = extract_bearer(&parts.headers)
            .ok_or_else(|| AppError::unauthorized("MISSING_DEVICE_TOKEN", "Missing device Bearer token"))?;
        let tok_hash = hash_token(token);

        let row: Option<(Uuid, Uuid, Uuid, String, String, Option<String>, String, chrono::DateTime<Utc>, bool)> =
            sqlx::query_as(
                r#"
                SELECT
                  d.id, d.tenant_id, d.outlet_id, d.role::text, d.status::text,
                  d.revoked_reason, d.device_pubkey_b64, dt.rotated_at,
                  (dt.prev_token_hash = $1) AS used_prev
                FROM device_tokens dt
                JOIN devices d ON d.id = dt.device_id
                WHERE dt.token_hash = $1
                   OR (dt.prev_token_hash = $1 AND dt.prev_token_grace_until > now())
                "#,
            )
            .bind(&tok_hash)
            .fetch_optional(&state.db)
            .await?;

        let Some((device_id, tenant_id, outlet_id, role_str, status, revoked_reason, pubkey_b64, rotated_at, used_previous_token)) = row
        else {
            return Err(AppError::unauthorized(
                "INVALID_DEVICE_TOKEN",
                "Device credentials are invalid or have been replaced.",
            ));
        };

        // Once the client presents the latest token, immediately expire any previous grace token.
        if !used_previous_token {
            let _ = sqlx::query(
                "UPDATE device_tokens SET prev_token_hash = NULL, prev_token_grace_until = NULL WHERE device_id = $1 AND prev_token_hash IS NOT NULL",
            )
            .bind(device_id)
            .execute(&state.db)
            .await;
        }

        Ok(Self {
            device_id,
            tenant_id,
            outlet_id,
            role: parse_device_role(&role_str),
            status,
            revoked_reason,
            pubkey_b64,
            rotated_at,
            used_previous_token,
        })
    }
}
