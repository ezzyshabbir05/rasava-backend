use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use axum_extra::extract::CookieJar;
use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use crate::domain::india::{normalize_phone, state_name_from_code, validate_fssai, validate_gstin, validate_pan, validate_pincode};
use crate::domain::{new_id, UserRole};
use uuid::Uuid;

use crate::auth::{
    build_refresh_cookie, extract_client_ip, generate_opaque_token, hash_password, hash_token,
    parse_user_role, sign_access_token, verify_password, AuthUser, ADMIN_REFRESH_COOKIE,
    OWNER_REFRESH_COOKIE,
};
use crate::db::record_audit;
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
    /// Optional explicit portal scope ("OWNER" | "ADMIN"). Defaults to auto from role.
    pub scope: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RefreshRequest {
    pub scope: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ChangePasswordRequest {
    pub current_password: String,
    pub new_password: String,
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
    format!("{prefix}-{}", &id[id.len() - 6..].to_ascii_uppercase())
}

pub async fn register(
    State(state): State<AppState>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(req): Json<RegisterRequest>,
) -> AppResult<(StatusCode, CookieJar, Json<AuthResponse>)> {
    let ip_opt = extract_client_ip(&headers);
    let ip_key = ip_opt.as_deref().unwrap_or("unknown");
    let reg_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM auth_attempts WHERE action = 'REGISTER' AND ip_address = $1 AND attempted_at > now() - interval '60 minutes'",
    )
    .bind(ip_key)
    .fetch_one(&state.db)
    .await?;
    if reg_count >= 10 {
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
    if req.business_name.trim().is_empty() || req.full_name.trim().is_empty() || req.outlet_name.trim().is_empty() {
        return Err(AppError::bad_request("MISSING_FIELDS", "Business name, owner name, and outlet name are required"));
    }

    let phone = normalize_phone(&req.phone)
        .map_err(|e| AppError::bad_request("INVALID_PHONE", e.to_string()))?;
    let pincode = validate_pincode(&req.pincode)
        .map_err(|e| AppError::bad_request("INVALID_PINCODE", e.to_string()))?;

    let (gstin, gst_state_code, resolved_state) = match req.gstin.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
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
        Some(raw) => Some(validate_pan(raw).map_err(|e| AppError::bad_request("INVALID_PAN", e.to_string()))?),
        None => None,
    };

    let fssai_number = match req.fssai_number.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(validate_fssai(raw).map_err(|e| AppError::bad_request("INVALID_FSSAI", e.to_string()))?),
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

    let ip = extract_client_ip(&headers);
    let ua = headers
        .get(axum::http::header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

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
        r#"
        INSERT INTO outlet_licenses (id, tenant_id, outlet_id, status)
        VALUES ($1, $2, $3, 'PENDING_ACTIVATION')
        "#,
    )
    .bind(license_id)
    .bind(tenant_id)
    .bind(outlet_id)
    .execute(&mut *tx)
    .await?;

    let raw_refresh = generate_opaque_token();
    let refresh_hash = hash_token(&raw_refresh);
    let expires_at = Utc::now() + Duration::days(state.config.refresh_ttl_days);
    sqlx::query(
        r#"
        INSERT INTO user_sessions (id, user_id, family_id, cookie_scope, refresh_token_hash, user_agent, ip_address, expires_at)
        VALUES ($1, $2, $3, 'OWNER', $4, $5, $6, $7)
        "#,
    )
    .bind(new_id())
    .bind(user_id)
    .bind(new_id())
    .bind(&refresh_hash)
    .bind(ua)
    .bind(ip.as_deref())
    .bind(expires_at)
    .execute(&mut *tx)
    .await?;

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
        ip.as_deref(),
    )
    .await?;

    tx.commit().await?;
    record_auth_attempt(&state.db, "REGISTER", ip_key, Some(&email), "SUCCESS").await;

    let access_token = sign_access_token(&state.config, user_id, Some(tenant_id), UserRole::TenantOwner)?;
    let jar = jar.add(build_refresh_cookie(&state.config, "OWNER", raw_refresh, false));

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
    let ip = extract_client_ip(&headers);
    let ip_key = ip.as_deref().unwrap_or("unknown");

    let (failed_cnt, total_cnt): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
          COUNT(*) FILTER (WHERE outcome <> 'SUCCESS')::bigint,
          COUNT(*)::bigint
        FROM auth_attempts
        WHERE action = 'LOGIN'
          AND ip_address = $1
          AND attempted_at > now() - interval '15 minutes'
        "#,
    )
    .bind(ip_key)
    .fetch_one(&state.db)
    .await?;
    if failed_cnt >= 10 || total_cnt >= 30 {
        record_auth_attempt(&state.db, "LOGIN", ip_key, Some(&email), "RATE_LIMITED").await;
        return Err(AppError::too_many_requests(
            "LOGIN_RATE_LIMITED",
            "Too many sign-in attempts. Please wait 15 minutes and try again.",
        ));
    }

    let row: Option<(Uuid, Option<Uuid>, Option<String>, String, Option<String>, String, String, String, bool)> =
        sqlx::query_as(
            r#"
            SELECT u.id, u.tenant_id, t.display_name, u.email::text, u.phone, u.full_name, u.password_hash, u.role::text, u.is_active
            FROM users u
            LEFT JOIN tenants t ON t.id = u.tenant_id
            WHERE u.email = $1
            "#,
        )
        .bind(&email)
        .fetch_optional(&state.db)
        .await?;

    let Some((user_id, tenant_id, tenant_name, user_email, phone, full_name, password_hash, role_text, is_active)) = row
    else {
        record_auth_attempt(&state.db, "LOGIN", ip_key, Some(&email), "INVALID").await;
        return Err(AppError::unauthorized("INVALID_CREDENTIALS", "Invalid email or password"));
    };

    if !is_active {
        record_auth_attempt(&state.db, "LOGIN", ip_key, Some(&email), "DISABLED").await;
        return Err(AppError::forbidden("ACCOUNT_DISABLED", "This account has been disabled"));
    }

    if !verify_password(&req.password, &password_hash) {
        record_auth_attempt(&state.db, "LOGIN", ip_key, Some(&email), "INVALID").await;
        return Err(AppError::unauthorized("INVALID_CREDENTIALS", "Invalid email or password"));
    }

    let role = parse_user_role(&role_text);
    let requested_scope = req.scope.as_deref().unwrap_or(if role.is_platform_admin() { "ADMIN" } else { "OWNER" });
    if requested_scope == "ADMIN" && !role.is_platform_admin() {
        return Err(AppError::forbidden("ADMIN_REQUIRED", "Administrator account required for Admin Panel"));
    }
    if requested_scope == "OWNER" && role.is_platform_admin() {
        return Err(AppError::forbidden("OWNER_PORTAL_MISMATCH", "Please sign in via admin.rasava.in"));
    }

    let cookie_scope = if requested_scope == "ADMIN" { "ADMIN" } else { "OWNER" };
    let raw_refresh = generate_opaque_token();
    let refresh_hash = hash_token(&raw_refresh);
    let expires_at = Utc::now() + Duration::days(state.config.refresh_ttl_days);
    let ip = extract_client_ip(&headers);
    let ua = headers
        .get(axum::http::header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    let mut tx = state.db.begin().await?;
    sqlx::query("UPDATE users SET last_login_at = now() WHERE id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;

    sqlx::query(
        r#"
        INSERT INTO user_sessions (id, user_id, family_id, cookie_scope, refresh_token_hash, user_agent, ip_address, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        "#,
    )
    .bind(new_id())
    .bind(user_id)
    .bind(new_id())
    .bind(cookie_scope)
    .bind(&refresh_hash)
    .bind(ua)
    .bind(ip.as_deref())
    .bind(expires_at)
    .execute(&mut *tx)
    .await?;

    record_audit(
        &mut tx,
        tenant_id,
        None,
        Some(user_id),
        Some(role.as_str()),
        "USER_LOGIN",
        "user",
        Some(user_id),
        serde_json::json!({ "scope": cookie_scope }),
        ip.as_deref(),
    )
    .await?;
    tx.commit().await?;
    record_auth_attempt(&state.db, "LOGIN", ip_key, Some(&email), "SUCCESS").await;

    let access_token = sign_access_token(&state.config, user_id, tenant_id, role)?;
    let jar = jar.add(build_refresh_cookie(&state.config, cookie_scope, raw_refresh, false));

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
    body: Bytes,
) -> AppResult<(CookieJar, Json<AuthResponse>)> {
    let parsed_req: Option<RefreshRequest> = if body.is_empty() {
        None
    } else {
        serde_json::from_slice(&body).ok()
    };
    let scope = parsed_req
        .and_then(|r| r.scope)
        .unwrap_or_else(|| "OWNER".to_string());
    let cookie_scope = if scope == "ADMIN" { "ADMIN" } else { "OWNER" };
    let cookie_name = if cookie_scope == "ADMIN" {
        ADMIN_REFRESH_COOKIE
    } else {
        OWNER_REFRESH_COOKIE
    };

    let raw_token = jar
        .get(cookie_name)
        .map(|c| c.value().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::unauthorized("MISSING_REFRESH", "No refresh session found"))?;

    let token_hash = hash_token(&raw_token);
    let ip = extract_client_ip(&headers);
    let ua = headers
        .get(axum::http::header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    let mut tx = state.db.begin().await?;
    let sess: Option<(Uuid, Uuid, Uuid, Option<chrono::DateTime<Utc>>, chrono::DateTime<Utc>, String)> =
        sqlx::query_as(
            r#"
            SELECT id, user_id, family_id, revoked_at, expires_at, cookie_scope
            FROM user_sessions
            WHERE refresh_token_hash = $1
            FOR UPDATE
            "#,
        )
        .bind(&token_hash)
        .fetch_optional(&mut *tx)
        .await?;

    let Some((sess_id, user_id, family_id, revoked_at, expires_at, stored_scope)) = sess else {
        return Err(AppError::unauthorized("INVALID_REFRESH", "Refresh session is invalid"));
    };

    // OWASP refresh token reuse detection: if already revoked, revoke entire family!
    if revoked_at.is_some() {
        sqlx::query("UPDATE user_sessions SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL")
            .bind(family_id)
            .execute(&mut *tx)
            .await?;
        record_audit(
            &mut tx,
            None,
            None,
            Some(user_id),
            None,
            "REFRESH_TOKEN_REUSE_DETECTED",
            "user_session",
            Some(family_id),
            serde_json::json!({ "scope": stored_scope }),
            ip.as_deref(),
        )
        .await?;
        tx.commit().await?;
        return Err(AppError::unauthorized("SESSION_COMPROMISED", "Session revoked due to reuse detection. Please sign in again."));
    }

    if expires_at <= Utc::now() || stored_scope != cookie_scope {
        return Err(AppError::unauthorized("REFRESH_EXPIRED", "Refresh session expired"));
    }

    let user_row: (Option<Uuid>, Option<String>, String, Option<String>, String, String, bool) =
        sqlx::query_as(
            r#"
            SELECT u.tenant_id, t.display_name, u.email::text, u.phone, u.full_name, u.role::text, u.is_active
            FROM users u
            LEFT JOIN tenants t ON t.id = u.tenant_id
            WHERE u.id = $1
            "#,
        )
        .bind(user_id)
        .fetch_one(&mut *tx)
        .await?;

    if !user_row.6 {
        return Err(AppError::forbidden("ACCOUNT_DISABLED", "Account disabled"));
    }

    let new_sess_id = new_id();
    let new_raw = generate_opaque_token();
    let new_hash = hash_token(&new_raw);
    let new_expires = Utc::now() + Duration::days(state.config.refresh_ttl_days);

    sqlx::query("UPDATE user_sessions SET revoked_at = now(), replaced_by_id = $2 WHERE id = $1")
        .bind(sess_id)
        .bind(new_sess_id)
        .execute(&mut *tx)
        .await?;

    sqlx::query(
        r#"
        INSERT INTO user_sessions (id, user_id, family_id, cookie_scope, refresh_token_hash, user_agent, ip_address, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        "#,
    )
    .bind(new_sess_id)
    .bind(user_id)
    .bind(family_id)
    .bind(cookie_scope)
    .bind(&new_hash)
    .bind(ua)
    .bind(ip.as_deref())
    .bind(new_expires)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    let role = parse_user_role(&user_row.5);
    let access_token = sign_access_token(&state.config, user_id, user_row.0, role)?;
    let jar = jar.add(build_refresh_cookie(&state.config, cookie_scope, new_raw, false));

    Ok((
        jar,
        Json(AuthResponse {
            access_token,
            expires_in_secs: state.config.jwt_access_ttl_secs,
            user: UserProfile {
                id: user_id,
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
    jar: CookieJar,
    body: Bytes,
) -> AppResult<(CookieJar, StatusCode)> {
    let parsed_req: Option<RefreshRequest> = if body.is_empty() {
        None
    } else {
        serde_json::from_slice(&body).ok()
    };
    let scope = parsed_req
        .and_then(|r| r.scope)
        .unwrap_or_else(|| "OWNER".to_string());
    let cookie_scope = if scope == "ADMIN" { "ADMIN" } else { "OWNER" };
    let cookie_name = if cookie_scope == "ADMIN" {
        ADMIN_REFRESH_COOKIE
    } else {
        OWNER_REFRESH_COOKIE
    };

    if let Some(cookie) = jar.get(cookie_name) {
        let token_hash = hash_token(cookie.value());
        sqlx::query("UPDATE user_sessions SET revoked_at = now() WHERE refresh_token_hash = $1 AND revoked_at IS NULL")
            .bind(token_hash)
            .execute(&state.db)
            .await?;
    }

    let jar = jar.add(build_refresh_cookie(&state.config, cookie_scope, String::new(), true));
    Ok((jar, StatusCode::NO_CONTENT))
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
) -> AppResult<StatusCode> {
    if req.new_password.len() < 8 {
        return Err(AppError::bad_request(
            "WEAK_PASSWORD",
            "New password must be at least 8 characters long",
        ));
    }
    let ip = extract_client_ip(&headers);
    let ip_key = ip.as_deref().unwrap_or("unknown");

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
    // Revoke all refresh sessions so stolen sessions cannot persist after password change
    sqlx::query("UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL")
        .bind(user.user_id)
        .execute(&mut *tx)
        .await?;
    record_audit(
        &mut tx,
        user.tenant_id,
        None,
        Some(user.user_id),
        Some(user.role.as_str()),
        "USER_PASSWORD_CHANGE",
        "user",
        Some(user.user_id),
        serde_json::json!({}),
        ip.as_deref(),
    )
    .await?;
    tx.commit().await?;
    record_auth_attempt(&state.db, "CHANGE_PASSWORD", ip_key, Some(&email), "SUCCESS").await;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn logout_all(
    State(state): State<AppState>,
    headers: HeaderMap,
    jar: CookieJar,
    user: AuthUser,
) -> AppResult<(CookieJar, StatusCode)> {
    let mut tx = state.db.begin().await?;
    sqlx::query("UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL")
        .bind(user.user_id)
        .execute(&mut *tx)
        .await?;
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

    let scope = if user.role.is_platform_admin() { "ADMIN" } else { "OWNER" };
    let jar = jar.add(build_refresh_cookie(&state.config, scope, String::new(), true));
    Ok((jar, StatusCode::NO_CONTENT))
}
