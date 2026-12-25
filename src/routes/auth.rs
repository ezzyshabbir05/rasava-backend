use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use axum_extra::extract::CookieJar;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::auth::sessions::{
    create_session_tx, list_active_sessions, revoke_all_user_sessions, revoke_other_sessions,
    revoke_session_by_token, revoke_session_family, rotate_or_grace_session_tx, ActiveSessionDto,
    SessionMeta,
};
use crate::auth::{
    build_refresh_cookie, extract_client_ip, extract_refresh_candidates, extract_user_agent,
    hash_password, hash_token, parse_user_role, sign_access_token, verify_password, AuthUser,
};
use crate::db::record_audit;
use crate::domain::india::{
    normalize_phone, state_name_from_code, validate_fssai, validate_gstin, validate_pan,
    validate_pincode,
};
use crate::domain::{new_id, UserRole};
use crate::error::{AppError, AppResult};
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct RegisterRequest {
    pub business_name: String,
    pub full_name: String,
    pub email: String,
    pub phone: String,
    pub password: String,
    // First outlet (India-first fields)
    pub outlet_name: String,
    pub outlet_code: Option<String>,
    pub gstin: Option<String>,
    pub pan_number: Option<String>,
    pub fssai_number: Option<String>,
    pub address_line1: String,
    pub address_line2: Option<String>,
    pub city: String,
    pub state_name: String,
    pub pincode: String,
}

#[derive(Debug, Deserialize)]
pub struct LoginRequest {
    pub email: String,
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct ChangePasswordRequest {
    pub current_password: String,
    pub new_password: String,
}

#[derive(Debug, Serialize)]
pub struct UserProfile {
    pub id: Uuid,
    pub tenant_id: Option<Uuid>,
    pub tenant_name: Option<String>,
    pub email: String,
    pub phone: Option<String>,
    pub full_name: String,
    pub role: UserRole,
}

#[derive(Debug, Serialize)]
pub struct AuthResponse {
    pub access_token: String,
    pub expires_in_secs: i64,
    pub user: UserProfile,
}

fn generate_code(prefix: &str) -> String {
    let id = new_id().simple().to_string();
    format!("{prefix}-{}", id[id.len() - 6..].to_ascii_uppercase())
}

fn session_meta(headers: &HeaderMap) -> SessionMeta {
    SessionMeta {
        user_agent: extract_user_agent(headers),
        ip_address: extract_client_ip(headers),
    }
}

async fn record_auth_attempt(
    pool: &sqlx::PgPool,
    action: &str,
    ip: &str,
    email: Option<&str>,
    outcome: &str,
) {
    let email_hash = email.map(|e| hash_token(&e.trim().to_lowercase()));
    let _ = sqlx::query(
        "INSERT INTO auth_attempts (id, action, ip_address, email_hash, outcome) VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(new_id())
    .bind(action)
    .bind(ip)
    .bind(email_hash)
    .bind(outcome)
    .execute(pool)
    .await;
}

pub async fn register(
    State(state): State<AppState>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<RegisterRequest>,
) -> AppResult<(StatusCode, CookieJar, Json<AuthResponse>)> {
    let meta = session_meta(&headers);
    let ip_key = meta.ip_address.as_deref().unwrap_or("unknown");

    let reg_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM auth_attempts WHERE action = 'REGISTER' AND ip_address = $1 AND attempted_at > now() - interval '60 minutes'",
    )
    .bind(ip_key)
    .fetch_one(&state.db)
    .await?;
    if reg_count >= 15 {
        record_auth_attempt(&state.db, "REGISTER", ip_key, Some(&req.email), "RATE_LIMITED").await;
        return Err(AppError::too_many_requests(
            "REGISTER_RATE_LIMITED",
            "Too many registration attempts from this network. Please try again later.",
        ));
    }

    let email = req.email.trim().to_lowercase();
    if !email.contains('@') || email.len() < 5 {
        return Err(AppError::bad_request("INVALID_EMAIL", "Please provide a valid email address"));
    }
    if req.password.len() < 8 {
        return Err(AppError::bad_request(
            "WEAK_PASSWORD",
            "Password must be at least 8 characters long",
        ));
    }
    if req.business_name.trim().is_empty()
        || req.full_name.trim().is_empty()
        || req.outlet_name.trim().is_empty()
    {
        return Err(AppError::bad_request(
            "MISSING_FIELDS",
            "Business name, owner name, and outlet name are required",
        ));
    }

    let phone = normalize_phone(&req.phone)
        .map_err(|e| AppError::bad_request("INVALID_PHONE", e.to_string()))?;
    let pincode = validate_pincode(&req.pincode)
        .map_err(|e| AppError::bad_request("INVALID_PINCODE", e.to_string()))?;

    let (gstin, gst_state_code, resolved_state) = match req
        .gstin
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => {
            let (norm, sc) = validate_gstin(raw)
                .map_err(|e| AppError::bad_request("INVALID_GSTIN", e.to_string()))?;
            let sn = state_name_from_code(&sc)
                .map(str::to_string)
                .unwrap_or_else(|| req.state_name.trim().to_string());
            (Some(norm), Some(sc), sn)
        }
        None => (None, None, req.state_name.trim().to_string()),
    };

    let pan_number = match req.pan_number.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            Some(validate_pan(raw).map_err(|e| AppError::bad_request("INVALID_PAN", e.to_string()))?)
        }
        None => None,
    };

    let fssai_number = match req.fssai_number.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(
            validate_fssai(raw).map_err(|e| AppError::bad_request("INVALID_FSSAI", e.to_string()))?,
        ),
        None => None,
    };

    let password_hash = hash_password(&req.password)?;
    let tenant_id = new_id();
    let user_id = new_id();
    let outlet_id = new_id();
    let license_id = new_id();
    let tenant_code = generate_code("TEN");
    let outlet_code = req
        .outlet_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_uppercase())
        .unwrap_or_else(|| generate_code("OUT"));

    let mut tx = crate::db::begin_admin_tx(&state.db).await?;

    sqlx::query(
        r#"
        INSERT INTO tenants (id, code, legal_name, display_name, primary_email, primary_phone)
        VALUES ($1, $2, $3, $3, $4, $5)
        "#,
    )
    .bind(tenant_id)
    .bind(&tenant_code)
    .bind(req.business_name.trim())
    .bind(&email)
    .bind(&phone)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO users (id, tenant_id, email, phone, full_name, password_hash, role, last_login_at)
        VALUES ($1, $2, $3, $4, $5, $6, 'TENANT_OWNER', now())
        "#,
    )
    .bind(user_id)
    .bind(tenant_id)
    .bind(&email)
    .bind(&phone)
    .bind(req.full_name.trim())
    .bind(&password_hash)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO outlets
          (id, tenant_id, outlet_code, trade_name, legal_name, gstin, gst_state_code, pan_number, fssai_number,
           address_line1, address_line2, city, state_name, pincode, phone, email)
        VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
        "#,
    )
    .bind(outlet_id)
    .bind(tenant_id)
    .bind(&outlet_code)
    .bind(req.outlet_name.trim())
    .bind(req.business_name.trim())
    .bind(gstin)
    .bind(gst_state_code)
    .bind(pan_number)
    .bind(fssai_number)
    .bind(req.address_line1.trim())
    .bind(req.address_line2.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.city.trim())
    .bind(&resolved_state)
    .bind(&pincode)
    .bind(&phone)
    .bind(&email)
    .execute(&mut *tx)
    .await?;

    // No free trial: starts strictly as PENDING_ACTIVATION
    sqlx::query(
        "INSERT INTO outlet_licenses (id, tenant_id, outlet_id, status) VALUES ($1, $2, $3, 'PENDING_ACTIVATION')",
    )
    .bind(license_id)
    .bind(tenant_id)
    .bind(outlet_id)
    .execute(&mut *tx)
    .await?;

    crate::services::outlet_defaults::ensure_outlet_defaults(&mut tx, tenant_id, outlet_id).await?;

    let (family_id, raw_refresh) =
        create_session_tx(&mut tx, user_id, state.config.refresh_ttl_days, &meta).await?;

    record_audit(
        &mut tx,
        Some(tenant_id),
        Some(outlet_id),
        Some(user_id),
        Some("TENANT_OWNER"),
        "TENANT_REGISTER",
        "tenant",
        Some(tenant_id),
        serde_json::json!({ "outlet_code": outlet_code, "city": req.city.trim() }),
        meta.ip_address.as_deref(),
    )
    .await?;

    tx.commit().await?;
    record_auth_attempt(&state.db, "REGISTER", ip_key, Some(&email), "SUCCESS").await;

    let access_token = sign_access_token(
        &state.config,
        user_id,
        family_id,
        Some(tenant_id),
        UserRole::TenantOwner,
    )?;
    let jar = jar.add(build_refresh_cookie(&state.config, raw_refresh, false));

    Ok((
        StatusCode::CREATED,
        jar,
        Json(AuthResponse {
            access_token,
            expires_in_secs: state.config.jwt_access_ttl_secs,
            user: UserProfile {
                id: user_id,
                tenant_id: Some(tenant_id),
                tenant_name: Some(req.business_name.trim().to_string()),
                email,
                phone: Some(phone),
                full_name: req.full_name.trim().to_string(),
                role: UserRole::TenantOwner,
            },
        }),
    ))
}

pub async fn login(
    State(state): State<AppState>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<LoginRequest>,
) -> AppResult<(CookieJar, Json<AuthResponse>)> {
    let email = req.email.trim().to_lowercase();
    let email_hash = hash_token(&email);
    let meta = session_meta(&headers);
    let ip_key = meta.ip_address.as_deref().unwrap_or("unknown");

    // Rate-limit FAILED attempts per (IP, email) and generously per IP — never punish valid logins on shared Wi-Fi.
    let (email_failed_cnt, ip_failed_cnt): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
          COUNT(*) FILTER (WHERE email_hash = $2 AND outcome <> 'SUCCESS')::bigint,
          COUNT(*) FILTER (WHERE outcome <> 'SUCCESS')::bigint
        FROM auth_attempts
        WHERE action = 'LOGIN'
          AND ip_address = $1
          AND attempted_at > now() - interval '15 minutes'
        "#,
    )
    .bind(ip_key)
    .bind(&email_hash)
    .fetch_one(&state.db)
    .await?;
    if email_failed_cnt >= 10 || ip_failed_cnt >= 30 {
        record_auth_attempt(&state.db, "LOGIN", ip_key, Some(&email), "RATE_LIMITED").await;
        return Err(AppError::too_many_requests(
            "LOGIN_RATE_LIMITED",
            "Too many failed sign-in attempts. Please wait 15 minutes and try again.",
        ));
    }

    type LoginUserRow = (Uuid, Option<Uuid>, Option<String>, String, Option<String>, String, String, String, bool, bool);
    let row: Option<LoginUserRow> = sqlx::query_as(
            r#"
            SELECT u.id, u.tenant_id, t.display_name, u.email::text, u.phone, u.full_name, u.password_hash, u.role::text, u.is_active, COALESCE(t.is_active, TRUE)
            FROM users u
            LEFT JOIN tenants t ON t.id = u.tenant_id
            WHERE u.email = $1
            "#,
        )
        .bind(&email)
        .fetch_optional(&state.db)
        .await?;

    let Some((user_id, tenant_id, tenant_name, user_email, phone, full_name, password_hash, role_text, is_active, tenant_active)) = row
    else {
        record_auth_attempt(&state.db, "LOGIN", ip_key, Some(&email), "INVALID").await;
        return Err(AppError::unauthorized("INVALID_CREDENTIALS", "Invalid email or password"));
    };

    if !is_active {
        record_auth_attempt(&state.db, "LOGIN", ip_key, Some(&email), "DISABLED").await;
        return Err(AppError::forbidden("ACCOUNT_DISABLED", "This account has been disabled"));
    }
    if !tenant_active {
        record_auth_attempt(&state.db, "LOGIN", ip_key, Some(&email), "TENANT_DISABLED").await;
        return Err(AppError::forbidden("TENANT_DISABLED", "This restaurant account has been disabled"));
    }
    if !verify_password(&req.password, &password_hash) {
        record_auth_attempt(&state.db, "LOGIN", ip_key, Some(&email), "INVALID").await;
        return Err(AppError::unauthorized("INVALID_CREDENTIALS", "Invalid email or password"));
    }

    let role = parse_user_role(&role_text);
    let mut tx = state.db.begin().await?;
    sqlx::query("UPDATE users SET last_login_at = now() WHERE id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;

    let (family_id, raw_refresh) =
        create_session_tx(&mut tx, user_id, state.config.refresh_ttl_days, &meta).await?;

    record_audit(
        &mut tx,
        tenant_id,
        None,
        Some(user_id),
        Some(role.as_str()),
        "USER_LOGIN",
        "user",
        Some(user_id),
        serde_json::json!({ "session_family_id": family_id }),
        meta.ip_address.as_deref(),
    )
    .await?;
    tx.commit().await?;
    record_auth_attempt(&state.db, "LOGIN", ip_key, Some(&email), "SUCCESS").await;

    let access_token = sign_access_token(&state.config, user_id, family_id, tenant_id, role)?;
    let jar = jar.add(build_refresh_cookie(&state.config, raw_refresh, false));

    Ok((
        jar,
        Json(AuthResponse {
            access_token,
            expires_in_secs: state.config.jwt_access_ttl_secs,
            user: UserProfile {
                id: user_id,
                tenant_id,
                tenant_name,
                email: user_email,
                phone,
                full_name,
                role,
            },
        }),
    ))
}

pub async fn refresh(
    State(state): State<AppState>,
    headers: HeaderMap,
    jar: CookieJar,
) -> AppResult<(CookieJar, Json<AuthResponse>)> {
    let candidates = extract_refresh_candidates(&headers);
    if candidates.is_empty() {
        return Err(AppError::unauthorized("MISSING_REFRESH", "No refresh session found"));
    }

    let meta = session_meta(&headers);
    let now = Utc::now();
    let mut last_err: Option<AppError> = None;
    let mut resolved = None;

    // Try newest-first so stale duplicate cookies from an old COOKIE_DOMAIN never break refresh.
    for raw_token in &candidates {
        let mut tx = state.db.begin().await?;
        match rotate_or_grace_session_tx(
            &mut tx,
            raw_token,
            state.config.refresh_ttl_days,
            &meta,
            now,
        )
        .await
        {
            Ok(r) => {
                resolved = Some((tx, r));
                break;
            }
            Err(err) => {
                if err.code == "SESSION_COMPROMISED" {
                    tx.commit().await?;
                }
                let try_next = candidates.len() > 1
                    && matches!(err.code, "INVALID_REFRESH" | "SESSION_REVOKED" | "REFRESH_EXPIRED");
                last_err = Some(err);
                if !try_next {
                    break;
                }
            }
        }
    }

    let Some((mut tx, res)) = resolved else {
        return Err(last_err.unwrap_or_else(|| {
            AppError::unauthorized("INVALID_REFRESH", "Refresh session is invalid")
        }));
    };

    type RefreshUserRow = (Option<Uuid>, Option<String>, String, Option<String>, String, String, bool, bool);
    let user_row: RefreshUserRow = sqlx::query_as(
            r#"
            SELECT u.tenant_id, t.display_name, u.email::text, u.phone, u.full_name, u.role::text, u.is_active, COALESCE(t.is_active, TRUE)
            FROM users u
            LEFT JOIN tenants t ON t.id = u.tenant_id
            WHERE u.id = $1
            "#,
        )
        .bind(res.user_id)
        .fetch_one(&mut *tx)
        .await?;

    if !user_row.6 {
        return Err(AppError::forbidden("ACCOUNT_DISABLED", "Account disabled"));
    }
    if !user_row.7 {
        return Err(AppError::forbidden("TENANT_DISABLED", "This restaurant account has been disabled"));
    }

    tx.commit().await?;

    let role = parse_user_role(&user_row.5);
    let access_token =
        sign_access_token(&state.config, res.user_id, res.family_id, user_row.0, role)?;
    let jar = match res.rotated_token {
        Some(new_raw) => jar.add(build_refresh_cookie(&state.config, new_raw, false)),
        None => jar,
    };

    Ok((
        jar,
        Json(AuthResponse {
            access_token,
            expires_in_secs: state.config.jwt_access_ttl_secs,
            user: UserProfile {
                id: res.user_id,
                tenant_id: user_row.0,
                tenant_name: user_row.1,
                email: user_row.2,
                phone: user_row.3,
                full_name: user_row.4,
                role,
            },
        }),
    ))
}

pub async fn logout(
    State(state): State<AppState>,
    headers: HeaderMap,
    jar: CookieJar,
) -> AppResult<(CookieJar, StatusCode)> {
    for val in extract_refresh_candidates(&headers) {
        revoke_session_by_token(&state.db, &val).await?;
    }
    let jar = jar.add(build_refresh_cookie(&state.config, String::new(), true));
    Ok((jar, StatusCode::NO_CONTENT))
}

pub async fn logout_all(
    State(state): State<AppState>,
    headers: HeaderMap,
    jar: CookieJar,
    user: AuthUser,
) -> AppResult<(CookieJar, StatusCode)> {
    let mut tx = state.db.begin().await?;
    revoke_all_user_sessions(&mut tx, user.user_id).await?;
    record_audit(
        &mut tx,
        user.tenant_id,
        None,
        Some(user.user_id),
        Some(user.role.as_str()),
        "USER_LOGOUT_ALL",
        "user",
        Some(user.user_id),
        serde_json::json!({}),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;

    let jar = jar.add(build_refresh_cookie(&state.config, String::new(), true));
    Ok((jar, StatusCode::NO_CONTENT))
}

pub async fn list_sessions(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<Vec<ActiveSessionDto>>> {
    let sessions = list_active_sessions(&state.db, user.user_id, user.session_id).await?;
    Ok(Json(sessions))
}

pub async fn revoke_session(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: AuthUser,
    Path(family_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let mut tx = state.db.begin().await?;
    let found = revoke_session_family(&mut tx, user.user_id, family_id).await?;
    if !found {
        return Err(AppError::not_found("SESSION_NOT_FOUND", "Active session not found"));
    }
    record_audit(
        &mut tx,
        user.tenant_id,
        None,
        Some(user.user_id),
        Some(user.role.as_str()),
        "USER_SESSION_REVOKE",
        "user_session",
        Some(family_id),
        serde_json::json!({}),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn me(
    State(state): State<AppState>,
    user: AuthUser,
) -> AppResult<Json<UserProfile>> {
    let row: (Option<Uuid>, Option<String>, String, Option<String>, String, String) = sqlx::query_as(
        r#"
        SELECT u.tenant_id, t.display_name, u.email::text, u.phone, u.full_name, u.role::text
        FROM users u
        LEFT JOIN tenants t ON t.id = u.tenant_id
        WHERE u.id = $1
        "#,
    )
    .bind(user.user_id)
    .fetch_one(&state.db)
    .await?;

    Ok(Json(UserProfile {
        id: user.user_id,
        tenant_id: row.0,
        tenant_name: row.1,
        email: row.2,
        phone: row.3,
        full_name: row.4,
        role: parse_user_role(&row.5),
    }))
}

pub async fn change_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: AuthUser,
    Json(req): Json<ChangePasswordRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if req.new_password.len() < 8 {
        return Err(AppError::bad_request(
            "WEAK_PASSWORD",
            "New password must be at least 8 characters long",
        ));
    }
    let meta = session_meta(&headers);
    let ip_key = meta.ip_address.as_deref().unwrap_or("unknown");

    let (password_hash, email): (String, String) =
        sqlx::query_as("SELECT password_hash, email::text FROM users WHERE id = $1")
            .bind(user.user_id)
            .fetch_one(&state.db)
            .await?;

    if !verify_password(&req.current_password, &password_hash) {
        record_auth_attempt(&state.db, "CHANGE_PASSWORD", ip_key, Some(&email), "INVALID").await;
        return Err(AppError::unauthorized("INVALID_CREDENTIALS", "Current password is incorrect"));
    }

    let new_hash = hash_password(&req.new_password)?;
    let mut tx = state.db.begin().await?;
    sqlx::query("UPDATE users SET password_hash = $2 WHERE id = $1")
        .bind(user.user_id)
        .bind(&new_hash)
        .execute(&mut *tx)
        .await?;

    // Keep the current browser session signed in; revoke every OTHER device immediately.
    let revoked_count = revoke_other_sessions(&mut tx, user.user_id, user.session_id).await?;
    record_audit(
        &mut tx,
        user.tenant_id,
        None,
        Some(user.user_id),
        Some(user.role.as_str()),
        "USER_PASSWORD_CHANGE",
        "user",
        Some(user.user_id),
        serde_json::json!({ "other_sessions_revoked": revoked_count }),
        meta.ip_address.as_deref(),
    )
    .await?;
    tx.commit().await?;
    record_auth_attempt(&state.db, "CHANGE_PASSWORD", ip_key, Some(&email), "SUCCESS").await;

    Ok(Json(serde_json::json!({
        "ok": true,
        "other_sessions_revoked": revoked_count,
    })))
}
