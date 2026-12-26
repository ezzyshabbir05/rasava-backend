use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::http::StatusCode;
use axum::Json;
use axum_extra::extract::CookieJar;
use chrono::{DateTime, Utc};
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
use crate::db::{begin_tenant_tx, record_audit};
use crate::domain::india::{
    normalize_phone, state_name_from_code, validate_fssai, validate_gstin, validate_pincode,
};
use crate::domain::{new_id, UserRole};
use crate::error::{AppError, AppResult};
use crate::services::outlet_defaults::ensure_outlet_defaults;
use crate::state::AppState;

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

#[derive(Debug, Deserialize)]
pub struct CompleteSetupRequest {
    pub new_password: Option<String>,
    pub full_name: Option<String>,
    pub phone: Option<String>,
    pub outlet_id: Uuid,
    pub trade_name: String,
    pub legal_name: Option<String>,
    pub gstin: Option<String>,
    pub fssai_number: Option<String>,
    pub address_line1: String,
    pub city: String,
    pub state_name: String,
    pub pincode: String,
    pub day_cutoff_hour: Option<i16>,
    // Billing rules
    pub gst_registration_type: Option<String>,
    pub tax_pricing_mode: Option<String>,
    pub round_off_mode: Option<String>,
    pub invoice_number_template: Option<String>,
    pub kot_prefix: Option<String>,
    pub require_manager_pin_for_cancel: Option<bool>,
    pub require_manager_pin_for_reprint: Option<bool>,
    // Owner POS staff profile
    pub staff_username: Option<String>,
    pub staff_pin: Option<String>,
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
    pub must_change_password: bool,
    pub setup_completed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize)]
pub struct AuthResponse {
    pub access_token: String,
    pub expires_in_secs: i64,
    pub user: UserProfile,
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

    type LoginUserRow = (Uuid, Option<Uuid>, Option<String>, String, Option<String>, String, String, String, bool, bool, bool, Option<DateTime<Utc>>);
    let row: Option<LoginUserRow> = sqlx::query_as(
            r#"
            SELECT u.id, u.tenant_id, t.display_name, u.email::text, u.phone, u.full_name, u.password_hash, u.role::text, u.is_active, COALESCE(t.is_active, TRUE), u.must_change_password, u.setup_completed_at
            FROM users u
            LEFT JOIN tenants t ON t.id = u.tenant_id
            WHERE u.email = $1
            "#,
        )
        .bind(&email)
        .fetch_optional(&state.db)
        .await?;

    let Some((user_id, tenant_id, tenant_name, user_email, phone, full_name, password_hash, role_text, is_active, tenant_active, must_change_password, setup_completed_at)) = row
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
                must_change_password,
                setup_completed_at,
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

    type RefreshUserRow = (Option<Uuid>, Option<String>, String, Option<String>, String, String, bool, bool, bool, Option<DateTime<Utc>>);
    let user_row: RefreshUserRow = sqlx::query_as(
            r#"
            SELECT u.tenant_id, t.display_name, u.email::text, u.phone, u.full_name, u.role::text, u.is_active, COALESCE(t.is_active, TRUE), u.must_change_password, u.setup_completed_at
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
                must_change_password: user_row.8,
                setup_completed_at: user_row.9,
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
    type MeRow = (Option<Uuid>, Option<String>, String, Option<String>, String, String, bool, Option<DateTime<Utc>>);
    let row: MeRow = sqlx::query_as(
        r#"
        SELECT u.tenant_id, t.display_name, u.email::text, u.phone, u.full_name, u.role::text, u.must_change_password, u.setup_completed_at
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
        must_change_password: row.6,
        setup_completed_at: row.7,
    }))
}

/// First-login onboarding completion endpoint.
/// Intentionally does NOT allow modifying the account's login email address.
pub async fn complete_setup(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: AuthUser,
    Json(req): Json<CompleteSetupRequest>,
) -> AppResult<Json<UserProfile>> {
    let tenant_id = user
        .tenant_id
        .ok_or_else(|| AppError::forbidden("FORBIDDEN", "Only restaurant accounts complete outlet setup."))?;
    let meta = session_meta(&headers);

    let (must_change_pw, existing_name, existing_phone): (bool, String, Option<String>) =
        sqlx::query_as("SELECT must_change_password, full_name, phone FROM users WHERE id = $1")
            .bind(user.user_id)
            .fetch_one(&state.db)
            .await?;

    let new_pw_hash = match req.new_password.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(pw) => {
            if pw.len() < 8 {
                return Err(AppError::bad_request("WEAK_PASSWORD", "New password must be at least 8 characters long."));
            }
            Some(hash_password(pw)?)
        }
        None if must_change_pw => {
            return Err(AppError::bad_request(
                "PASSWORD_CHANGE_REQUIRED",
                "Please set a new permanent password before completing setup.",
            ));
        }
        None => None,
    };

    let clean_pin = match req.staff_pin.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => {
            if p.len() < 4 || p.len() > 6 || !p.bytes().all(|b| b.is_ascii_digit()) {
                return Err(AppError::bad_request("INVALID_PIN", "Quick PIN must be 4 to 6 digits."));
            }
            Some(hash_password(p)?)
        }
        None => None,
    };

    let phone = match req.phone.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(normalize_phone(raw).map_err(|e| AppError::bad_request("INVALID_PHONE", e.to_string()))?),
        None => existing_phone,
    };
    let pincode = validate_pincode(&req.pincode)
        .map_err(|e| AppError::bad_request("INVALID_PINCODE", e.to_string()))?;
    let (gstin, gst_state_code, resolved_state) = match req.gstin.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let (norm, sc) = validate_gstin(raw).map_err(|e| AppError::bad_request("INVALID_GSTIN", e.to_string()))?;
            let sn = state_name_from_code(&sc).map(str::to_string).unwrap_or_else(|| req.state_name.trim().to_string());
            (Some(norm), Some(sc), sn)
        }
        None => (None, None, req.state_name.trim().to_string()),
    };
    let fssai = match req.fssai_number.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(validate_fssai(raw).map_err(|e| AppError::bad_request("INVALID_FSSAI", e.to_string()))?),
        None => None,
    };

    let full_name = req
        .full_name
        .as_deref()
        .map(str::trim)
        .filter(|s| s.len() >= 2)
        .unwrap_or(&existing_name)
        .to_string();

    let mut tx = begin_tenant_tx(&state.db, tenant_id).await?;
    ensure_outlet_defaults(&mut tx, tenant_id, req.outlet_id).await?;

    sqlx::query(
        r#"
        UPDATE users SET
          full_name            = $2,
          phone                = COALESCE($3, phone),
          password_hash        = COALESCE($4, password_hash),
          must_change_password = FALSE,
          setup_completed_at   = now()
        WHERE id = $1
        "#,
    )
    .bind(user.user_id)
    .bind(&full_name)
    .bind(phone.as_deref())
    .bind(new_pw_hash.as_deref())
    .execute(&mut *tx)
    .await?;

    if new_pw_hash.is_some() {
        let _ = revoke_other_sessions(&mut tx, user.user_id, user.session_id).await?;
    }

    sqlx::query(
        r#"
        UPDATE outlets SET
          trade_name      = $2,
          legal_name      = COALESCE($3, legal_name),
          gstin           = COALESCE($4, gstin),
          gst_state_code  = COALESCE($5, gst_state_code),
          fssai_number    = COALESCE($6, fssai_number),
          address_line1   = $7,
          city            = $8,
          state_name      = $9,
          pincode         = $10,
          phone           = COALESCE($11, phone),
          day_cutoff_hour = COALESCE($12, day_cutoff_hour)
        WHERE id = $1
        "#,
    )
    .bind(req.outlet_id)
    .bind(req.trade_name.trim())
    .bind(req.legal_name.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(gstin.as_deref())
    .bind(gst_state_code.as_deref())
    .bind(fssai.as_deref())
    .bind(req.address_line1.trim())
    .bind(req.city.trim())
    .bind(&resolved_state)
    .bind(&pincode)
    .bind(phone.as_deref())
    .bind(req.day_cutoff_hour.map(|h| h.clamp(0, 12)))
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        UPDATE outlet_settings SET
          gst_registration_type           = COALESCE($2, gst_registration_type),
          tax_pricing_mode                = COALESCE($3, tax_pricing_mode),
          round_off_mode                  = COALESCE($4, round_off_mode),
          invoice_number_template         = COALESCE($5, invoice_number_template),
          kot_prefix                      = COALESCE($6, kot_prefix),
          require_manager_pin_for_cancel  = COALESCE($7, require_manager_pin_for_cancel),
          require_manager_pin_for_reprint = COALESCE($8, require_manager_pin_for_reprint),
          version                         = version + 1
        WHERE outlet_id = $1
        "#,
    )
    .bind(req.outlet_id)
    .bind(req.gst_registration_type.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.tax_pricing_mode.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.round_off_mode.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.invoice_number_template.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.kot_prefix.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.require_manager_pin_for_cancel)
    .bind(req.require_manager_pin_for_reprint)
    .execute(&mut *tx)
    .await?;

    // Update the auto-created Owner POS staff profile if username/PIN provided.
    let owner_staff_id: Option<Uuid> = sqlx::query_scalar(
        r#"
        SELECT sp.id
        FROM staff_profiles sp
        JOIN staff_outlet_assignments soa ON soa.staff_id = sp.id
        JOIN roles r ON r.id = sp.role_id
        WHERE soa.outlet_id = $1 AND sp.is_active = TRUE
        ORDER BY r.is_super_role DESC, sp.created_at ASC
        LIMIT 1
        "#,
    )
    .bind(req.outlet_id)
    .fetch_optional(&mut *tx)
    .await?;

    if let Some(sid) = owner_staff_id {
        let clean_username = req
            .staff_username
            .as_deref()
            .map(|s| s.trim().to_lowercase())
            .filter(|s| s.len() >= 2);
        sqlx::query(
            r#"
            UPDATE staff_profiles SET
              username  = COALESCE($2, username),
              full_name = $3,
              pin_hash  = COALESCE($4, pin_hash),
              version   = version + 1
            WHERE id = $1
            "#,
        )
        .bind(sid)
        .bind(clean_username.as_deref())
        .bind(&full_name)
        .bind(clean_pin.as_deref())
        .execute(&mut *tx)
        .await?;
    }

    sqlx::query(
        "UPDATE outlet_sync_cursors SET settings_version = settings_version + 1, staff_version = staff_version + 1, updated_at = now() WHERE outlet_id = $1",
    )
    .bind(req.outlet_id)
    .execute(&mut *tx)
    .await?;

    record_audit(
        &mut tx,
        Some(tenant_id),
        Some(req.outlet_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        "OWNER_SETUP_COMPLETE",
        "outlet",
        Some(req.outlet_id),
        serde_json::json!({ "password_changed": new_pw_hash.is_some(), "pin_updated": clean_pin.is_some() }),
        meta.ip_address.as_deref(),
    )
    .await?;

    type OutRow = (Option<String>, String, Option<String>, String, String, bool, Option<DateTime<Utc>>);
    let out: OutRow = sqlx::query_as(
        r#"
        SELECT t.display_name, u.email::text, u.phone, u.full_name, u.role::text, u.must_change_password, u.setup_completed_at
        FROM users u
        LEFT JOIN tenants t ON t.id = u.tenant_id
        WHERE u.id = $1
        "#,
    )
    .bind(user.user_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;

    state.notify_outlet(req.outlet_id, "OUTLET_UPDATED");
    state.notify_outlet(req.outlet_id, "SETTINGS_UPDATED");
    state.notify_outlet(req.outlet_id, "STAFF_UPDATED");

    Ok(Json(UserProfile {
        id: user.user_id,
        tenant_id: Some(tenant_id),
        tenant_name: out.0,
        email: out.1,
        phone: out.2,
        full_name: out.3,
        role: parse_user_role(&out.4),
        must_change_password: out.5,
        setup_completed_at: out.6,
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
    sqlx::query("UPDATE users SET password_hash = $2, must_change_password = FALSE WHERE id = $1")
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
