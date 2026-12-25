use chrono::{DateTime, Duration, Utc};
use serde::Serialize;
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::auth::password::{generate_opaque_token, hash_token};
use crate::db::record_audit;
use crate::domain::new_id;
use crate::error::{AppError, AppResult};

/// Benign rotation grace window so concurrent refreshes from multiple tabs,
/// React StrictMode double-mounts, or slow mobile retries never kill a healthy session family.
pub const REFRESH_ROTATION_GRACE_SECS: i64 = 60;

#[derive(Debug, Clone)]
pub struct SessionMeta {
    pub user_agent: Option<String>,
    pub ip_address: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActiveSessionDto {
    pub family_id: Uuid,
    pub device_label: String,
    pub ip_address: Option<String>,
    pub created_at: DateTime<Utc>,
    pub last_used_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
    pub is_current: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum RevokedRefreshAction {
    /// Rotated within grace window — return fresh access token without rotating cookie.
    GraceReuse,
    /// Explicitly revoked/logged out (`replaced_by_id IS NULL`) — reject cleanly.
    RejectedRevoked,
    /// Rotated token replayed past grace window — revoke entire session family.
    CompromisedReuse,
}

pub struct RefreshSessionResult {
    pub user_id: Uuid,
    pub family_id: Uuid,
    /// Some(new_raw_token) when rotated; None during benign concurrent grace reuse.
    pub rotated_token: Option<String>,
}

pub fn classify_revoked_refresh(
    replaced_by_id: Option<Uuid>,
    revoked_at: DateTime<Utc>,
    now: DateTime<Utc>,
) -> RevokedRefreshAction {
    match replaced_by_id {
        None => RevokedRefreshAction::RejectedRevoked,
        Some(_) if now - revoked_at <= Duration::seconds(REFRESH_ROTATION_GRACE_SECS) => {
            RevokedRefreshAction::GraceReuse
        }
        Some(_) => RevokedRefreshAction::CompromisedReuse,
    }
}

pub fn parse_device_label(user_agent: Option<&str>) -> String {
    let Some(ua) = user_agent.map(str::trim).filter(|s| !s.is_empty()) else {
        return "Unknown Device".to_string();
    };
    let lower = ua.to_ascii_lowercase();
    let browser = if lower.contains("edg/") {
        "Edge"
    } else if lower.contains("chrome/") && !lower.contains("edg/") {
        "Chrome"
    } else if lower.contains("firefox/") {
        "Firefox"
    } else if lower.contains("safari/") && !lower.contains("chrome/") {
        "Safari"
    } else if lower.contains("electron/") {
        "Rasava Desktop"
    } else {
        "Browser"
    };
    let os = if lower.contains("windows") {
        "Windows"
    } else if lower.contains("mac os") || lower.contains("macintosh") {
        "macOS"
    } else if lower.contains("android") {
        "Android"
    } else if lower.contains("iphone") || lower.contains("ipad") {
        "iOS"
    } else if lower.contains("linux") {
        "Linux"
    } else {
        ""
    };
    if os.is_empty() {
        browser.to_string()
    } else {
        format!("{browser} on {os}")
    }
}

/// Starts a brand-new independent session family (multi-device, multi-location safe).
pub async fn create_session_tx(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
    ttl_days: i64,
    meta: &SessionMeta,
) -> AppResult<(Uuid, String)> {
    let family_id = new_id();
    let raw_refresh = generate_opaque_token();
    let refresh_hash = hash_token(&raw_refresh);
    let now = Utc::now();
    let expires_at = now + Duration::days(ttl_days);

    sqlx::query(
        r#"
        INSERT INTO user_sessions
          (id, user_id, family_id, refresh_token_hash, user_agent, ip_address, expires_at, last_used_at)
        VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8)
        "#,
    )
    .bind(new_id())
    .bind(user_id)
    .bind(family_id)
    .bind(&refresh_hash)
    .bind(meta.user_agent.as_deref())
    .bind(meta.ip_address.as_deref())
    .bind(expires_at)
    .bind(now)
    .execute(&mut **tx)
    .await?;

    Ok((family_id, raw_refresh))
}

/// Validates and rotates a refresh token, honoring the 60s benign concurrent grace window.
pub async fn rotate_or_grace_session_tx(
    tx: &mut Transaction<'_, Postgres>,
    raw_token: &str,
    ttl_days: i64,
    meta: &SessionMeta,
    now: DateTime<Utc>,
) -> AppResult<RefreshSessionResult> {
    let token_hash = hash_token(raw_token);
    #[derive(sqlx::FromRow)]
    struct RefreshLookupRow {
        id: Uuid,
        user_id: Uuid,
        family_id: Uuid,
        replaced_by_id: Option<Uuid>,
        revoked_at: Option<DateTime<Utc>>,
        expires_at: DateTime<Utc>,
    }

    let row = sqlx::query_as::<_, RefreshLookupRow>(
        r#"
        SELECT id, user_id, family_id, replaced_by_id, revoked_at, expires_at
        FROM user_sessions
        WHERE refresh_token_hash = $1
        FOR UPDATE
        "#,
    )
    .bind(&token_hash)
    .fetch_optional(&mut **tx)
    .await?;

    let Some(r) = row else {
        return Err(AppError::unauthorized("INVALID_REFRESH", "Refresh session is invalid"));
    };
    let (sess_id, user_id, family_id, replaced_by_id, revoked_at, expires_at) =
        (r.id, r.user_id, r.family_id, r.replaced_by_id, r.revoked_at, r.expires_at);

    if let Some(rev_at) = revoked_at {
        match classify_revoked_refresh(replaced_by_id, rev_at, now) {
            RevokedRefreshAction::GraceReuse => {
                // Ensure the family still has an active tip (not explicitly logged out right after rotation).
                let tip_active: bool = sqlx::query_scalar(
                    "SELECT EXISTS(SELECT 1 FROM user_sessions WHERE family_id = $1 AND revoked_at IS NULL AND expires_at > $2)",
                )
                .bind(family_id)
                .bind(now)
                .fetch_one(&mut **tx)
                .await?;
                if !tip_active {
                    return Err(AppError::unauthorized(
                        "SESSION_REVOKED",
                        "Session has been signed out. Please sign in again.",
                    ));
                }
                return Ok(RefreshSessionResult {
                    user_id,
                    family_id,
                    rotated_token: None,
                });
            }
            RevokedRefreshAction::RejectedRevoked => {
                return Err(AppError::unauthorized(
                    "SESSION_REVOKED",
                    "Session has been signed out. Please sign in again.",
                ));
            }
            RevokedRefreshAction::CompromisedReuse => {
                sqlx::query("UPDATE user_sessions SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL")
                    .bind(family_id)
                    .execute(&mut **tx)
                    .await?;
                record_audit(
                    tx,
                    None,
                    None,
                    Some(user_id),
                    None,
                    "REFRESH_TOKEN_REUSE_DETECTED",
                    "user_session",
                    Some(family_id),
                    serde_json::json!({}),
                    meta.ip_address.as_deref(),
                )
                .await?;
                return Err(AppError::unauthorized(
                    "SESSION_COMPROMISED",
                    "Session revoked due to token reuse. Please sign in again.",
                ));
            }
        }
    }

    if expires_at <= now {
        return Err(AppError::unauthorized("REFRESH_EXPIRED", "Refresh session expired"));
    }

    let new_sess_id = new_id();
    let new_raw = generate_opaque_token();
    let new_hash = hash_token(&new_raw);
    let new_expires = now + Duration::days(ttl_days);

    sqlx::query("UPDATE user_sessions SET revoked_at = $2, replaced_by_id = $3 WHERE id = $1")
        .bind(sess_id)
        .bind(now)
        .bind(new_sess_id)
        .execute(&mut **tx)
        .await?;

    sqlx::query(
        r#"
        INSERT INTO user_sessions
          (id, user_id, family_id, refresh_token_hash, user_agent, ip_address, expires_at, last_used_at)
        VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8)
        "#,
    )
    .bind(new_sess_id)
    .bind(user_id)
    .bind(family_id)
    .bind(&new_hash)
    .bind(meta.user_agent.as_deref())
    .bind(meta.ip_address.as_deref())
    .bind(new_expires)
    .bind(now)
    .execute(&mut **tx)
    .await?;

    Ok(RefreshSessionResult {
        user_id,
        family_id,
        rotated_token: Some(new_raw),
    })
}

/// Revokes the entire family corresponding to a refresh token cookie (safe on logout).
pub async fn revoke_session_by_token(pool: &PgPool, raw_token: &str) -> AppResult<()> {
    let token_hash = hash_token(raw_token);
    sqlx::query(
        r#"
        UPDATE user_sessions
        SET revoked_at = now()
        WHERE revoked_at IS NULL
          AND family_id = (SELECT family_id FROM user_sessions WHERE refresh_token_hash = $1 LIMIT 1)
        "#,
    )
    .bind(token_hash)
    .execute(pool)
    .await?;
    Ok(())
}

/// Revokes a specific session family owned by `user_id`.
pub async fn revoke_session_family(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
    family_id: Uuid,
) -> AppResult<bool> {
    let res = sqlx::query(
        "UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND family_id = $2 AND revoked_at IS NULL",
    )
    .bind(user_id)
    .bind(family_id)
    .execute(&mut **tx)
    .await?;
    Ok(res.rows_affected() > 0)
}

/// Revokes every active session family for `user_id` except `keep_family_id`.
pub async fn revoke_other_sessions(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
    keep_family_id: Uuid,
) -> AppResult<u64> {
    let res = sqlx::query(
        "UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND family_id <> $2 AND revoked_at IS NULL",
    )
    .bind(user_id)
    .bind(keep_family_id)
    .execute(&mut **tx)
    .await?;
    Ok(res.rows_affected())
}

/// Revokes every active session family for `user_id`.
pub async fn revoke_all_user_sessions(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
) -> AppResult<u64> {
    let res = sqlx::query(
        "UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL",
    )
    .bind(user_id)
    .execute(&mut **tx)
    .await?;
    Ok(res.rows_affected())
}

/// Lists all currently active session families for `user_id`.
pub async fn list_active_sessions(
    pool: &PgPool,
    user_id: Uuid,
    current_family_id: Uuid,
) -> AppResult<Vec<ActiveSessionDto>> {
    #[derive(sqlx::FromRow)]
    struct ActiveSessionRow {
        family_id: Uuid,
        user_agent: Option<String>,
        ip_address: Option<String>,
        started_at: DateTime<Utc>,
        last_used_at: DateTime<Utc>,
        expires_at: DateTime<Utc>,
    }

    let rows = sqlx::query_as::<_, ActiveSessionRow>(
        r#"
        SELECT
          family_id,
          user_agent,
          ip_address,
          (SELECT MIN(s2.created_at) FROM user_sessions s2 WHERE s2.family_id = s.family_id) AS started_at,
          last_used_at,
          expires_at
        FROM user_sessions s
        WHERE s.user_id = $1
          AND s.revoked_at IS NULL
          AND s.expires_at > now()
        ORDER BY (s.family_id = $2) DESC, s.last_used_at DESC
        "#,
    )
    .bind(user_id)
    .bind(current_family_id)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| ActiveSessionDto {
            family_id: r.family_id,
            device_label: parse_device_label(r.user_agent.as_deref()),
            ip_address: r.ip_address,
            created_at: r.started_at,
            last_used_at: r.last_used_at,
            expires_at: r.expires_at,
            is_current: r.family_id == current_family_id,
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refresh_reuse_respects_rotation_grace_window() {
        let now = Utc::now();
        let next = Some(new_id());

        assert_eq!(
            classify_revoked_refresh(next, now - Duration::seconds(10), now),
            RevokedRefreshAction::GraceReuse
        );
        assert_eq!(
            classify_revoked_refresh(next, now - Duration::seconds(90), now),
            RevokedRefreshAction::CompromisedReuse
        );
        assert_eq!(
            classify_revoked_refresh(None, now - Duration::seconds(2), now),
            RevokedRefreshAction::RejectedRevoked
        );
    }

    #[test]
    fn parses_device_labels_cleanly() {
        assert_eq!(
            parse_device_label(Some("Mozilla/5.0 (Windows NT 10.0) Chrome/130.0.0.0 Safari/537.36")),
            "Chrome on Windows"
        );
        assert_eq!(
            parse_device_label(Some("Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari/605.1.15")),
            "Safari on macOS"
        );
        assert_eq!(parse_device_label(None), "Unknown Device");
    }
}
