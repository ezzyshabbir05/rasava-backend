use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use uuid::Uuid;

use crate::auth::{extract_client_ip, hash_password, AdminUser};
use crate::db::{begin_admin_tx, record_audit};
use crate::domain::india::{normalize_phone, state_name_from_code, validate_gstin, validate_pincode};
use crate::domain::pricing::{derive_effective_status, monthly_equivalent_paise};
use crate::domain::{new_id, LicenseStatus};
use crate::error::{AppError, AppResult};
use crate::routes::admin_licenses::{apply_plan_tx, ActivateOrRenewRequest};
use crate::routes::outlets_billing::LicenseTransactionDto;
use crate::services::station_ops::{ensure_master_station_tx, fetch_station_dto, list_station_events};
use crate::services::licensing::{fetch_outlet_license, parse_license_status, LicenseSummary};
use crate::services::provisioning::{
    ensure_outlet_owner_staff_tx, generate_owner_email, generate_temp_password,
};
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct CreateRestaurantRequest {
    pub business_name: String,
    pub owner_name: String,
    pub phone: String,
    pub email: Option<String>,
    pub trade_name: Option<String>,
    pub gstin: Option<String>,
    pub address_line1: Option<String>,
    pub city: String,
    pub state_name: String,
    pub pincode: Option<String>,
    pub plan_code: String,
    pub is_complimentary: Option<bool>,
    pub notes: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct CreateRestaurantCredentials {
    pub email: String,
    pub temp_password: String,
    pub staff_username: String,
    pub staff_password: String,
}

#[derive(Debug, Serialize)]
pub struct CreateRestaurantResponse {
    pub tenant_id: Uuid,
    pub outlet_id: Uuid,
    pub outlet_code: String,
    pub business_name: String,
    pub trade_name: String,
    pub license: LicenseSummary,
    pub credentials: CreateRestaurantCredentials,
}

#[derive(Debug, Serialize)]
pub struct AdminOverviewResponse {
    pub total_tenants: i64,
    pub total_outlets: i64,
    pub active_outlets: i64,
    pub pending_activation_outlets: i64,
    pub grace_period_outlets: i64,
    pub expired_outlets: i64,
    pub suspended_outlets: i64,
    pub expiring_in_7_days: i64,
    pub active_master_stations: i64,
    pub mrr_minor: i64,
    pub arr_minor: i64,
}

#[derive(Debug, Deserialize)]
pub struct OutletFilterQuery {
    pub search: Option<String>,
    pub status: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct AdminOutletListItem {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub tenant_name: String,
    pub outlet_code: String,
    pub trade_name: String,
    pub city: String,
    pub state_name: String,
    pub gstin: Option<String>,
    pub phone: String,
    pub master_station_code: String,
    pub master_station_status: String,
    pub license: LicenseSummary,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct AdminTenantItem {
    pub id: Uuid,
    pub code: String,
    pub legal_name: String,
    pub display_name: String,
    pub primary_email: String,
    pub primary_phone: String,
    pub outlets_count: i64,
    pub active_outlets_count: i64,
    pub is_active: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct UpdatePlanRequest {
    pub name: Option<String>,
    pub description: Option<String>,
    pub price_minor: Option<i64>,
    pub paid_months: Option<i16>,
    pub bonus_months: Option<i16>,
    pub grace_days: Option<i16>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct AuditLogDto {
    pub id: Uuid,
    pub tenant_id: Option<Uuid>,
    pub outlet_id: Option<Uuid>,
    pub actor_user_id: Option<Uuid>,
    pub actor_role: Option<String>,
    pub action: String,
    pub entity_type: String,
    pub entity_id: Option<Uuid>,
    pub metadata: serde_json::Value,
    pub ip_address: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct PairingAttemptDto {
    pub id: Uuid,
    pub action: String,
    pub ip_address: String,
    pub code_prefix: Option<String>,
    pub outcome: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct AdminComplianceUpdateRequest {
    pub legal_name: Option<String>,
    pub gstin: Option<String>,
    pub invoice_number_template: Option<String>,
    pub reason: String,
}

#[derive(Debug, Serialize, FromRow)]
struct AdminOutletDetailRow {
    id: Uuid,
    tenant_id: Uuid,
    tenant_name: String,
    outlet_code: String,
    trade_name: String,
    legal_name: String,
    gstin: Option<String>,
    gst_state_code: Option<String>,
    pan_number: Option<String>,
    fssai_number: Option<String>,
    address_line1: String,
    city: String,
    state_name: String,
    pincode: String,
    phone: String,
    email: Option<String>,
    created_at: DateTime<Utc>,
}

pub async fn overview(
    State(state): State<AppState>,
    _admin: AdminUser,
) -> AppResult<Json<AdminOverviewResponse>> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let total_tenants: i64 = sqlx::query_scalar("SELECT COUNT(*)::bigint FROM tenants")
        .fetch_one(&mut *tx)
        .await?;
    let active_master_stations: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM outlet_master_stations WHERE status = 'ACTIVE'",
    )
    .fetch_one(&mut *tx)
    .await?;

    type OverviewLicenseRow = (String, Option<DateTime<Utc>>, Option<DateTime<Utc>>, Option<i64>, Option<i16>, Option<i16>);
    let rows: Vec<OverviewLicenseRow> = sqlx::query_as(
            r#"
            SELECT ol.status::text, ol.valid_until, ol.grace_until, lp.price_minor, lp.paid_months, lp.bonus_months
            FROM outlet_licenses ol
            LEFT JOIN license_plans lp ON lp.id = ol.plan_id
            "#,
        )
        .fetch_all(&mut *tx)
        .await?;
    tx.commit().await?;

    let now = Utc::now();
    let seven_days = now + Duration::days(7);
    let mut active = 0i64;
    let mut pending = 0i64;
    let mut grace = 0i64;
    let mut expired = 0i64;
    let mut suspended = 0i64;
    let mut expiring_soon = 0i64;
    let mut mrr_minor = 0i64;

    for (status_text, valid_until, grace_until, price_minor, paid_months, bonus_months) in &rows {
        let eff = derive_effective_status(parse_license_status(status_text), *valid_until, *grace_until, now);
        match eff {
            LicenseStatus::PendingActivation => pending += 1,
            LicenseStatus::Active => {
                active += 1;
                if let (Some(p), Some(pm), Some(bm)) = (*price_minor, *paid_months, *bonus_months) {
                    mrr_minor += monthly_equivalent_paise(p, pm, bm);
                }
                if let Some(v) = valid_until
                    && *v <= seven_days
                {
                    expiring_soon += 1;
                }
            }
            LicenseStatus::GracePeriod => {
                grace += 1;
                expiring_soon += 1;
            }
            LicenseStatus::Expired => expired += 1,
            LicenseStatus::Suspended => suspended += 1,
            LicenseStatus::Cancelled => {}
        }
    }

    Ok(Json(AdminOverviewResponse {
        total_tenants,
        total_outlets: rows.len() as i64,
        active_outlets: active,
        pending_activation_outlets: pending,
        grace_period_outlets: grace,
        expired_outlets: expired,
        suspended_outlets: suspended,
        expiring_in_7_days: expiring_soon,
        active_master_stations,
        mrr_minor,
        arr_minor: mrr_minor * 12,
    }))
}

pub async fn list_tenants(
    State(state): State<AppState>,
    _admin: AdminUser,
) -> AppResult<Json<Vec<AdminTenantItem>>> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let rows = sqlx::query_as::<_, AdminTenantItem>(
        r#"
        SELECT
          t.id, t.code, t.legal_name, t.display_name, t.primary_email::text AS primary_email, t.primary_phone,
          t.is_active, t.created_at,
          (SELECT COUNT(*)::bigint FROM outlets o WHERE o.tenant_id = t.id) AS outlets_count,
          (SELECT COUNT(*)::bigint FROM outlet_licenses ol WHERE ol.tenant_id = t.id AND ol.status = 'ACTIVE' AND ol.valid_until > now()) AS active_outlets_count
        FROM tenants t
        ORDER BY t.created_at DESC
        "#,
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn list_outlets(
    State(state): State<AppState>,
    _admin: AdminUser,
    Query(q): Query<OutletFilterQuery>,
) -> AppResult<Json<Vec<AdminOutletListItem>>> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let limit = q.limit.unwrap_or(100).clamp(1, 500);
    let pattern = q
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("%{}%", s.to_lowercase()));

    type OutletSearchRow = (Uuid, Uuid, String, String, String, String, String, Option<String>, String, String, String, DateTime<Utc>);
    let rows: Vec<OutletSearchRow> = sqlx::query_as(
            r#"
            SELECT
              o.id, o.tenant_id, t.display_name, o.outlet_code, o.trade_name,
              o.city, o.state_name, o.gstin::text, o.phone,
              COALESCE(ms.station_code, 'MS-' || o.outlet_code),
              COALESCE(ms.status::text, 'UNPAIRED'),
              o.created_at
            FROM outlets o
            JOIN tenants t ON t.id = o.tenant_id
            LEFT JOIN outlet_master_stations ms ON ms.outlet_id = o.id
            WHERE ($1::text IS NULL OR
              LOWER(o.trade_name) LIKE $1 OR
              LOWER(t.display_name) LIKE $1 OR
              LOWER(o.outlet_code) LIKE $1 OR
              LOWER(o.city) LIKE $1 OR
              LOWER(COALESCE(o.gstin::text, '')) LIKE $1 OR
              o.phone LIKE $1)
            ORDER BY o.created_at DESC
            LIMIT $2
            "#,
        )
        .bind(&pattern)
        .bind(limit)
        .fetch_all(&mut *tx)
        .await?;

    let now = Utc::now();
    let seven_days = now + Duration::days(7);
    let filter_status = q.status.as_deref().map(|s| s.trim().to_ascii_uppercase());
    let mut result = Vec::with_capacity(rows.len());
    for r in rows {
        let lic = fetch_outlet_license(&mut tx, r.0).await?.into_summary(now);
        if let Some(ref fs) = filter_status {
            if fs == "EXPIRING_7D" {
                let is_expiring = lic.status == LicenseStatus::GracePeriod
                    || (lic.status == LicenseStatus::Active
                        && lic.valid_until.is_some_and(|v| v <= seven_days));
                if !is_expiring {
                    continue;
                }
            } else if !fs.is_empty() && fs != "ALL" && lic.status.as_str() != fs.as_str() {
                continue;
            }
        }
        result.push(AdminOutletListItem {
            id: r.0,
            tenant_id: r.1,
            tenant_name: r.2,
            outlet_code: r.3,
            trade_name: r.4,
            city: r.5,
            state_name: r.6,
            gstin: r.7,
            phone: r.8,
            master_station_code: r.9,
            master_station_status: r.10,
            license: lic,
            created_at: r.11,
        });
    }
    tx.commit().await?;
    Ok(Json(result))
}

pub async fn get_outlet_detail(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let outlet = sqlx::query_as::<_, AdminOutletDetailRow>(
        r#"
        SELECT
          o.id, o.tenant_id, t.display_name AS tenant_name, o.outlet_code, o.trade_name, o.legal_name,
          o.gstin::text, o.gst_state_code::text, o.pan_number::text, o.fssai_number::text,
          o.address_line1, o.city, o.state_name, o.pincode::text, o.phone, o.email::text, o.created_at
        FROM outlets o
        JOIN tenants t ON t.id = o.tenant_id
        WHERE o.id = $1
        "#,
    )
    .bind(outlet_id)
    .fetch_one(&mut *tx)
    .await?;

    let license = fetch_outlet_license(&mut tx, outlet_id).await?.into_summary(Utc::now());
    let history = sqlx::query_as::<_, LicenseTransactionDto>(
        r#"
        SELECT
          lt.id, lt.outlet_id, lp.code AS plan_code, lp.name AS plan_name, lt.action,
          lt.paid_months, lt.bonus_months, lt.extra_days,
          lt.base_amount_minor, lt.discount_minor, lt.gst_amount_minor, lt.total_amount_minor,
          lt.is_complimentary, lt.payment_mode, lt.payment_reference, lt.receipt_number,
          lt.prev_valid_until, lt.new_valid_until, lt.notes,
          lt.is_voided, lt.void_reason, lt.created_at
        FROM license_transactions lt
        LEFT JOIN license_plans lp ON lp.id = lt.plan_id
        WHERE lt.outlet_id = $1
        ORDER BY lt.created_at DESC
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    let master_station = fetch_station_dto(&mut tx, outlet_id).await?;
    let station_events = list_station_events(&mut tx, outlet_id, 50).await?;
    tx.commit().await?;

    Ok(Json(serde_json::json!({
        "outlet": outlet,
        "license": license,
        "history": history,
        "master_station": master_station,
        "station_events": station_events,
    })))
}

pub async fn update_plan(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Path(plan_id): Path<Uuid>,
    Json(req): Json<UpdatePlanRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if !admin.0.role.is_super_admin() {
        return Err(AppError::forbidden("SUPER_ADMIN_REQUIRED", "Only Super Admin can modify plans"));
    }
    let mut tx = begin_admin_tx(&state.db).await?;
    sqlx::query(
        r#"
        UPDATE license_plans SET
          name         = COALESCE($2, name),
          description  = COALESCE($3, description),
          price_minor  = COALESCE($4, price_minor),
          paid_months  = COALESCE($5, paid_months),
          bonus_months = COALESCE($6, bonus_months),
          grace_days   = COALESCE($7, grace_days),
          is_active    = COALESCE($8, is_active)
        WHERE id = $1
        "#,
    )
    .bind(plan_id)
    .bind(req.name.as_deref().map(str::trim))
    .bind(req.description.as_deref().map(str::trim))
    .bind(req.price_minor)
    .bind(req.paid_months)
    .bind(req.bonus_months)
    .bind(req.grace_days)
    .bind(req.is_active)
    .execute(&mut *tx)
    .await?;

    record_audit(
        &mut tx,
        None,
        None,
        Some(admin.0.user_id),
        Some(admin.0.role.as_str()),
        "PLAN_UPDATE",
        "license_plan",
        Some(plan_id),
        serde_json::json!({ "price_minor": req.price_minor, "bonus_months": req.bonus_months }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;

    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn list_audit_logs(
    State(state): State<AppState>,
    _admin: AdminUser,
) -> AppResult<Json<Vec<AuditLogDto>>> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let logs = sqlx::query_as::<_, AuditLogDto>(
        r#"
        SELECT id, tenant_id, outlet_id, actor_user_id, actor_role, action, entity_type, entity_id, metadata, ip_address, created_at
        FROM platform_audit_logs
        ORDER BY created_at DESC
        LIMIT 200
        "#,
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(logs))
}

pub async fn list_pairing_attempts(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<PairingAttemptDto>>> {
    let rows = sqlx::query_as::<_, PairingAttemptDto>(
        r#"
        SELECT id, action, ip_address, code_prefix, outcome, created_at
        FROM pairing_attempts
        WHERE outlet_id = $1
        ORDER BY created_at DESC
        LIMIT 50
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

pub async fn list_outlet_audit_logs(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<AuditLogDto>>> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let logs = sqlx::query_as::<_, AuditLogDto>(
        r#"
        SELECT id, tenant_id, outlet_id, actor_user_id, actor_role, action, entity_type, entity_id, metadata, ip_address, created_at
        FROM platform_audit_logs
        WHERE outlet_id = $1
        ORDER BY created_at DESC
        LIMIT 100
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(logs))
}

/// Platform Super-Admin compliance override for Petpooja-locked outlet fields:
/// Legal Name, verified GSTIN, and Rule 46 invoice number template resets.
pub async fn update_outlet_compliance(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<AdminComplianceUpdateRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if !admin.0.role.is_super_admin() {
        return Err(AppError::forbidden(
            "SUPER_ADMIN_REQUIRED",
            "Only Super Admin can update compliance fields (Legal Name, GSTIN, Bill Prefix).",
        ));
    }
    if req.reason.trim().len() < 3 {
        return Err(AppError::bad_request(
            "REASON_REQUIRED",
            "A clear verification reason is required for compliance changes.",
        ));
    }

    let (gstin, gst_state_code, derived_state) = match req.gstin.as_deref() {
        Some(raw) if !raw.trim().is_empty() => {
            let (norm, sc) = crate::domain::india::validate_gstin(raw)
                .map_err(|e| AppError::bad_request("INVALID_GSTIN", e.to_string()))?;
            let sn = crate::domain::india::state_name_from_code(&sc).map(str::to_string);
            (Some(norm), Some(sc), sn)
        }
        Some(_) => (None, None, None),
        None => (None, None, None),
    };

    if let Some(ref tpl) = req.invoice_number_template {
        let t = tpl.trim();
        if t.len() < 4 || t.len() > 24 {
            return Err(AppError::bad_request(
                "INVALID_TEMPLATE",
                "Invoice number template must be 4-24 characters.",
            ));
        }
    }

    let mut tx = begin_admin_tx(&state.db).await?;
    let tenant_id: Uuid = sqlx::query_scalar("SELECT tenant_id FROM outlets WHERE id = $1")
        .bind(outlet_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::not_found("OUTLET_NOT_FOUND", "Outlet not found"))?;

    crate::services::outlet_defaults::ensure_outlet_defaults(&mut tx, tenant_id, outlet_id).await?;

    sqlx::query(
        r#"
        UPDATE outlets SET
          legal_name     = COALESCE($2, legal_name),
          gstin          = CASE WHEN $3 THEN $4 ELSE gstin END,
          gst_state_code = CASE WHEN $3 THEN $5 ELSE gst_state_code END,
          state_name     = COALESCE($6, state_name)
        WHERE id = $1
        "#,
    )
    .bind(outlet_id)
    .bind(req.legal_name.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.gstin.is_some())
    .bind(gstin)
    .bind(gst_state_code)
    .bind(derived_state)
    .execute(&mut *tx)
    .await?;

    if let Some(ref tpl) = req.invoice_number_template {
        let next_ver: i64 = sqlx::query_scalar(
            "UPDATE outlet_sync_cursors SET settings_version = settings_version + 1 WHERE outlet_id = $1 RETURNING settings_version",
        )
        .bind(outlet_id)
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query(
            "UPDATE outlet_settings SET invoice_number_template = $2, version = $3 WHERE outlet_id = $1",
        )
        .bind(outlet_id)
        .bind(tpl.trim())
        .bind(next_ver)
        .execute(&mut *tx)
        .await?;
    }

    record_audit(
        &mut tx,
        Some(tenant_id),
        Some(outlet_id),
        Some(admin.0.user_id),
        Some(admin.0.role.as_str()),
        "ADMIN_COMPLIANCE_UPDATE",
        "outlet",
        Some(outlet_id),
        serde_json::json!({
            "legal_name": req.legal_name,
            "gstin": req.gstin,
            "invoice_number_template": req.invoice_number_template,
            "reason": req.reason.trim(),
        }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "OUTLET_UPDATED");
    if req.invoice_number_template.is_some() {
        state.notify_outlet(outlet_id, "SETTINGS_UPDATED");
    }

    Ok(Json(serde_json::json!({ "ok": true })))
}

/// Admin-only restaurant onboarding endpoint using minimal basic details.
/// Always requires a license `plan_code`, auto-provisions the initial Owner POS staff account
/// with a temporary POS password, and returns one-time generated login credentials.
pub async fn create_restaurant(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Json(req): Json<CreateRestaurantRequest>,
) -> AppResult<(StatusCode, Json<CreateRestaurantResponse>)> {
    let business_name = req.business_name.trim();
    let owner_name = req.owner_name.trim();
    let city = req.city.trim();
    let plan_code = req.plan_code.trim().to_ascii_uppercase();
    if business_name.len() < 2 || owner_name.len() < 2 || city.is_empty() {
        return Err(AppError::bad_request(
            "MISSING_FIELDS",
            "Business name, owner name, and city are required.",
        ));
    }
    if plan_code.is_empty() {
        return Err(AppError::bad_request(
            "LICENSE_PLAN_REQUIRED",
            "Select a license plan while creating a restaurant.",
        ));
    }
    let phone = normalize_phone(&req.phone)
        .map_err(|e| AppError::bad_request("INVALID_PHONE", e.to_string()))?;
    let pincode = match req.pincode.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => validate_pincode(raw).map_err(|e| AppError::bad_request("INVALID_PINCODE", e.to_string()))?,
        None => "000000".to_string(),
    };
    let (gstin, gst_state_code, resolved_state) = match req.gstin.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let (norm, sc) = validate_gstin(raw).map_err(|e| AppError::bad_request("INVALID_GSTIN", e.to_string()))?;
            let sn = state_name_from_code(&sc).map(str::to_string).unwrap_or_else(|| req.state_name.trim().to_string());
            (Some(norm), Some(sc), sn)
        }
        None => (None, None, req.state_name.trim().to_string()),
    };
    if resolved_state.is_empty() {
        return Err(AppError::bad_request("INVALID_STATE", "State name is required."));
    }

    let trade_name = req
        .trade_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(business_name);
    let address_line1 = req
        .address_line1
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(city);

    let email = match req.email.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let clean = raw.to_lowercase();
            if !clean.contains('@') || clean.len() < 5 {
                return Err(AppError::bad_request("INVALID_EMAIL", "Provide a valid email address."));
            }
            clean
        }
        None => generate_owner_email(business_name, &state.config.owner_email_domain),
    };

    let temp_password = generate_temp_password();
    let password_hash = hash_password(&temp_password)?;
    let tenant_id = new_id();
    let user_id = new_id();
    let outlet_id = new_id();
    let license_id = new_id();
    let tid_s = tenant_id.simple().to_string();
    let oid_s = outlet_id.simple().to_string();
    let tenant_code = format!("TEN-{}", tid_s[tid_s.len() - 6..].to_ascii_uppercase());
    let outlet_code = format!("OUT-{}", oid_s[oid_s.len() - 6..].to_ascii_uppercase());
    let ip = extract_client_ip(&headers);
    let now = Utc::now();

    let mut tx = begin_admin_tx(&state.db).await?;

    sqlx::query(
        "INSERT INTO tenants (id, code, legal_name, display_name, primary_email, primary_phone) VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(tenant_id)
    .bind(&tenant_code)
    .bind(business_name)
    .bind(trade_name)
    .bind(&email)
    .bind(&phone)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO users
          (id, tenant_id, email, phone, full_name, password_hash, role, must_change_password, setup_completed_at)
        VALUES
          ($1, $2, $3, $4, $5, $6, 'TENANT_OWNER', TRUE, NULL)
        "#,
    )
    .bind(user_id)
    .bind(tenant_id)
    .bind(&email)
    .bind(&phone)
    .bind(owner_name)
    .bind(&password_hash)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO outlets
          (id, tenant_id, outlet_code, trade_name, legal_name, gstin, gst_state_code, address_line1, city, state_name, pincode, phone, email)
        VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        "#,
    )
    .bind(outlet_id)
    .bind(tenant_id)
    .bind(&outlet_code)
    .bind(trade_name)
    .bind(business_name)
    .bind(gstin.as_deref())
    .bind(gst_state_code.as_deref())
    .bind(address_line1)
    .bind(city)
    .bind(&resolved_state)
    .bind(&pincode)
    .bind(&phone)
    .bind(&email)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "INSERT INTO outlet_licenses (id, tenant_id, outlet_id, status) VALUES ($1, $2, $3, 'PENDING_ACTIVATION')",
    )
    .bind(license_id)
    .bind(tenant_id)
    .bind(outlet_id)
    .execute(&mut *tx)
    .await?;

    // Activate required license immediately (supports comp only for Super Admin).
    let is_complimentary = req.is_complimentary.unwrap_or(false) && admin.0.role.is_super_admin();
    let _ = apply_plan_tx(
        &mut tx,
        &admin,
        ip.as_deref(),
        outlet_id,
        "ACTIVATE",
        &ActivateOrRenewRequest {
            plan_code,
            payment_mode: if is_complimentary { Some("ADMIN_COMP".into()) } else { None },
            payment_reference: None,
            discount_minor: None,
            is_complimentary: Some(is_complimentary),
            starts_at: Some(now),
            notes: req.notes,
        },
        now,
    )
    .await?;

    // Create the permanent canonical Master Station identity (MS-{outlet_code})
    let _ = ensure_master_station_tx(&mut tx, tenant_id, outlet_id, &outlet_code).await?;

    // Automatically create the initial Owner POS staff account with a temporary password.
    let staff = ensure_outlet_owner_staff_tx(
        &mut tx,
        tenant_id,
        outlet_id,
        owner_name,
        Some(&phone),
        None,
    )
    .await?;

    let license = fetch_outlet_license(&mut tx, outlet_id).await?.into_summary(now);

    record_audit(
        &mut tx,
        Some(tenant_id),
        Some(outlet_id),
        Some(admin.0.user_id),
        Some(admin.0.role.as_str()),
        "ADMIN_RESTAURANT_CREATE",
        "tenant",
        Some(tenant_id),
        serde_json::json!({
            "outlet_code": outlet_code,
            "email": email,
            "staff_username": staff.username,
            "plan_code": license.plan_code,
        }),
        ip.as_deref(),
    )
    .await?;

    tx.commit().await?;

    Ok((
        StatusCode::CREATED,
        Json(CreateRestaurantResponse {
            tenant_id,
            outlet_id,
            outlet_code,
            business_name: business_name.to_string(),
            trade_name: trade_name.to_string(),
            license,
            credentials: CreateRestaurantCredentials {
                email,
                temp_password,
                staff_username: staff.username,
                staff_password: staff.generated_password.unwrap_or_default(),
            },
        }),
    ))
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct SyncDeadLetterDto {
    pub client_event_id: Uuid,
    pub tenant_id: Uuid,
    pub outlet_id: Uuid,
    pub station_id: Option<Uuid>,
    pub event_type: String,
    pub error_message: Option<String>,
    pub received_at: DateTime<Utc>,
}

/// Lists quarantined (`DEAD_LETTER`) terminal sync events for support review.
pub async fn list_sync_dead_letters(
    State(state): State<AppState>,
    _admin: AdminUser,
) -> AppResult<Json<Vec<SyncDeadLetterDto>>> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let rows = sqlx::query_as::<_, SyncDeadLetterDto>(
        r#"
        SELECT client_event_id, tenant_id, outlet_id, station_id, event_type, error_message, created_at AS received_at
        FROM sync_event_receipts
        WHERE status = 'DEAD_LETTER'
        ORDER BY created_at DESC
        LIMIT 200
        "#,
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

/// Removes an acknowledged dead-letter receipt so a clean replay of that event ID is permitted.
pub async fn dismiss_sync_dead_letter(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Path(event_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let row: Option<(Uuid, Uuid, String)> = sqlx::query_as(
        "DELETE FROM sync_event_receipts WHERE client_event_id = $1 AND status = 'DEAD_LETTER' RETURNING tenant_id, outlet_id, event_type",
    )
    .bind(event_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((tenant_id, outlet_id, event_type)) = row else {
        return Err(AppError::not_found(
            "DEAD_LETTER_NOT_FOUND",
            "No quarantined sync event found with this ID.",
        ));
    };
    record_audit(
        &mut tx,
        Some(tenant_id),
        Some(outlet_id),
        Some(admin.0.user_id),
        Some(admin.0.role.as_str()),
        "ADMIN_DEAD_LETTER_DISMISS",
        "sync_event",
        Some(event_id),
        serde_json::json!({ "event_type": event_type }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
