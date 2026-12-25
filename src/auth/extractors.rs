use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use chrono::{DateTime, Utc};
use uuid::Uuid;

use crate::auth::jwt::verify_access_token;
use crate::auth::password::hash_token;
use crate::auth::{extract_bearer, parse_device_role, parse_user_role};
use crate::domain::{DeviceRole, UserRole};
use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// Authenticated user extracted from `Authorization: Bearer <jwt>`.
/// Performs a single lightweight indexed DB check so disabled accounts, role changes,
/// and revoked sessions (logout / logout-all / device revoke) take effect immediately.
#[derive(Debug, Clone)]
pub struct AuthUser {
    pub user_id: Uuid,
    pub session_id: Uuid,
    pub tenant_id: Option<Uuid>,
    pub role: UserRole,
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> AppResult<Self> {
        let token = extract_bearer(&parts.headers)
            .ok_or_else(|| AppError::unauthorized("MISSING_TOKEN", "Missing Bearer access token"))?;

        let claims = verify_access_token(&state.config, token)?;

        let active_row: Option<(bool, String, Option<Uuid>, bool, bool)> = sqlx::query_as(
            r#"
            SELECT
              u.is_active,
              u.role::text,
              u.tenant_id,
              COALESCE(t.is_active, TRUE),
              EXISTS(
                SELECT 1 FROM user_sessions s
                WHERE s.user_id = u.id
                  AND s.family_id = $2
                  AND s.revoked_at IS NULL
                  AND s.expires_at > now()
              ) AS session_active
            FROM users u
            LEFT JOIN tenants t ON t.id = u.tenant_id
            WHERE u.id = $1
            "#,
        )
        .bind(claims.sub)
        .bind(claims.sid)
        .fetch_optional(&state.db)
        .await?;

        let Some((user_active, db_role, db_tenant_id, tenant_active, session_active)) = active_row else {
            return Err(AppError::unauthorized("USER_NOT_FOUND", "Account no longer exists"));
        };
        if !user_active {
            return Err(AppError::forbidden("ACCOUNT_DISABLED", "This account has been disabled"));
        }
        if !tenant_active {
            return Err(AppError::forbidden("TENANT_DISABLED", "This restaurant account has been disabled"));
        }
        if !session_active {
            return Err(AppError::unauthorized("SESSION_REVOKED", "This session has been signed out. Please sign in again."));
        }
        if db_role != claims.role || db_tenant_id != claims.tid {
            return Err(AppError::unauthorized("TOKEN_STALE", "Account permissions changed. Please sign in again."));
        }

        Ok(Self {
            user_id: claims.sub,
            session_id: claims.sid,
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
    pub rotated_at: DateTime<Utc>,
    pub used_previous_token: bool,
}

impl FromRequestParts<AppState> for DeviceAuth {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> AppResult<Self> {
        let token = extract_bearer(&parts.headers)
            .ok_or_else(|| AppError::unauthorized("MISSING_DEVICE_TOKEN", "Missing device Bearer token"))?;
        let tok_hash = hash_token(token);

        #[derive(sqlx::FromRow)]
        struct DeviceAuthRow {
            id: Uuid,
            tenant_id: Uuid,
            outlet_id: Uuid,
            role: String,
            status: String,
            revoked_reason: Option<String>,
            device_pubkey_b64: String,
            rotated_at: DateTime<Utc>,
            used_prev: bool,
        }

        let row = sqlx::query_as::<_, DeviceAuthRow>(
            r#"
            SELECT
              d.id, d.tenant_id, d.outlet_id, d.role::text AS role, d.status::text AS status,
              d.revoked_reason, d.device_pubkey_b64, dt.rotated_at,
              COALESCE(dt.prev_token_hash = $1, FALSE) AS used_prev
            FROM device_tokens dt
            JOIN devices d ON d.id = dt.device_id
            WHERE dt.token_hash = $1
               OR (dt.prev_token_hash = $1 AND dt.prev_token_grace_until > now())
            "#,
        )
        .bind(&tok_hash)
        .fetch_optional(&state.db)
        .await?;

        let Some(r) = row else {
            return Err(AppError::unauthorized(
                "INVALID_DEVICE_TOKEN",
                "Device credentials are invalid or have been replaced.",
            ));
        };

        // Once the client presents the latest token, immediately expire any previous grace token.
        if !r.used_prev {
            let _ = sqlx::query(
                "UPDATE device_tokens SET prev_token_hash = NULL, prev_token_grace_until = NULL WHERE device_id = $1 AND prev_token_hash IS NOT NULL",
            )
            .bind(r.id)
            .execute(&state.db)
            .await;
        }

        Ok(Self {
            device_id: r.id,
            tenant_id: r.tenant_id,
            outlet_id: r.outlet_id,
            role: parse_device_role(&r.role),
            status: r.status,
            revoked_reason: r.revoked_reason,
            pubkey_b64: r.device_pubkey_b64,
            rotated_at: r.rotated_at,
            used_previous_token: r.used_prev,
        })
    }
}
