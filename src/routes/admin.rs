use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use crate::domain::pricing::{compute_license_window, compute_plan_amount, derive_effective_status, monthly_equivalent_paise};
use crate::domain::sync_code::{generate_sync_code, hash_sync_code, mask_sync_code};
use crate::domain::{new_id, LicenseStatus};
use sqlx::FromRow;
use uuid::Uuid;

use crate::auth::{extract_client_ip, extract_idempotency_key, hash_json_payload, AdminUser};
use crate::db::{
    begin_admin_tx, lookup_idempotency, next_receipt_number, record_audit, store_idempotency,
};
use crate::error::{AppError, AppResult};
use crate::licensing::{fetch_outlet_license, parse_license_status, LicenseSummary};
use crate::routes::outlets::{CreatedSyncCodeResponse, DeviceDto, LicenseTransactionDto, PaymentRequestDto};
use crate::state::AppState;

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
    pub active_devices: i64,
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
    pub active_devices_count: i64,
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

#[derive(Debug, Deserialize, Serialize)]
pub struct ActivateOrRenewRequest {
    pub plan_code: String, // "MONTHLY" | "QUARTERLY" | "YEARLY"
    pub payment_mode: Option<String>,
    pub payment_reference: Option<String>,
    pub discount_minor: Option<i64>,
    pub is_comp: Option<bool>,
    pub starts_at: Option<DateTime<Utc>>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct BulkLicenseRequest {
    pub outlet_ids: Vec<Uuid>,
    pub plan_code: String,
    pub payment_mode: Option<String>,
    pub payment_reference: Option<String>,
    pub discount_per_outlet_minor: Option<i64>,
    pub is_comp: Option<bool>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct VoidTransactionRequest {
    pub reason: String,
}

#[derive(Debug, Deserialize)]
pub struct RejectPaymentRequest {
    pub reason: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct ExtendDaysRequest {
    pub days: i64,
    pub reason: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct SuspendRequest {
    pub reason: String,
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

#[derive(Debug, Deserialize)]
pub struct AdminCreateSyncCodeRequest {
    pub terminal_name: String,
    pub ttl_minutes: Option<i64>,
    pub replace_existing_master: Option<bool>,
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
    pub metadata_json: serde_json::Value,
    pub ip_address: Option<String>,
    pub created_at: DateTime<Utc>,
}

pub async fn overview(
    State(state): State<AppState>,
    _admin: AdminUser,
) -> AppResult<Json<AdminOverviewResponse>> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let total_tenants: i64 = sqlx::query_scalar("SELECT COUNT(*)::bigint FROM tenants")
        .fetch_one(&mut *tx)
        .await?;
    let active_devices: i64 = sqlx::query_scalar("SELECT COUNT(*)::bigint FROM devices WHERE status = 'ACTIVE'")
        .fetch_one(&mut *tx)
        .await?;

    let rows: Vec<(String, Option<DateTime<Utc>>, Option<DateTime<Utc>>, Option<i64>, Option<i16>, Option<i16>)> =
        sqlx::query_as(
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
                if let Some(v) = valid_until {
                    if *v <= seven_days {
                        expiring_soon += 1;
                    }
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
        active_devices,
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

    let rows: Vec<(Uuid, Uuid, String, String, String, String, String, Option<String>, String, i64, DateTime<Utc>)> =
        sqlx::query_as(
            r#"
            SELECT
              o.id, o.tenant_id, t.display_name, o.outlet_code, o.trade_name,
              o.city, o.state_name, o.gstin::text, o.phone,
              (SELECT COUNT(*)::bigint FROM devices d WHERE d.outlet_id = o.id AND d.status = 'ACTIVE'),
              o.created_at
            FROM outlets o
            JOIN tenants t ON t.id = o.tenant_id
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
    let filter_status = q.status.as_deref().map(|s| s.to_ascii_uppercase());
    let mut result = Vec::with_capacity(rows.len());
    for r in rows {
        let lic = fetch_outlet_license(&mut tx, r.0).await?.into_summary(now);
        if let Some(ref fs) = filter_status {
            if !fs.is_empty() && fs != "ALL" && lic.status.as_str() != fs.as_str() {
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
            active_devices_count: r.9,
            license: lic,
            created_at: r.10,
        });
    }
    tx.commit().await?;
    Ok(Json(result))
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
          lt.is_comp, lt.payment_mode, lt.payment_reference, lt.receipt_number,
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
    let devices = sqlx::query_as::<_, DeviceDto>(
        r#"
        SELECT
          id, outlet_id, device_code, device_name, role::text AS role, status::text AS status,
          os_info, app_version, last_ip, last_seen_at, paired_at, revoked_at, revoked_reason
        FROM devices
        WHERE outlet_id = $1
        ORDER BY paired_at DESC
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(Json(serde_json::json!({
        "outlet": outlet,
        "license": license,
        "history": history,
        "devices": devices,
    })))
}

async fn apply_plan_activation_or_renewal(
    state: &AppState,
    headers: &HeaderMap,
    admin: &AdminUser,
    outlet_id: Uuid,
    action: &'static str,
    req: &ActivateOrRenewRequest,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    let endpoint = format!("{action}:{outlet_id}");
    let idem_key = extract_idempotency_key(headers);
    let req_hash = hash_json_payload(&serde_json::to_value(req).unwrap_or_default());
    let ip = extract_client_ip(headers);
    let now = Utc::now();

    let mut tx = begin_admin_tx(&state.db).await?;
    if let Some(ref k) = idem_key {
        if let Some((status, json)) = lookup_idempotency(&mut tx, k, &endpoint, &req_hash).await? {
            tx.commit().await?;
            return Ok((StatusCode::from_u16(status as u16).unwrap_or(StatusCode::OK), Json(json)));
        }
    }

    let plan: (Uuid, String, i64, bool, i32, i16, i16, i16) = sqlx::query_as(
        r#"
        SELECT id, name, price_minor, is_tax_applicable, gst_rate_bps, paid_months, bonus_months, grace_days
        FROM license_plans
        WHERE code = $1 AND is_active = TRUE
        "#,
    )
    .bind(req.plan_code.trim().to_ascii_uppercase())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::bad_request("INVALID_PLAN", "Selected license plan was not found or is inactive"))?;

    // Lock the outlet_licenses row to eliminate race conditions on concurrent renewals.
    let current: (Uuid, Uuid, String, Option<DateTime<Utc>>, Option<DateTime<Utc>>, i64) = sqlx::query_as(
        r#"
        SELECT id, tenant_id, status::text, valid_until, grace_until, license_version
        FROM outlet_licenses
        WHERE outlet_id = $1
        FOR UPDATE
        "#,
    )
    .bind(outlet_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("OUTLET_NOT_FOUND", "Outlet license record not found"))?;

    let stored_status = parse_license_status(&current.2);
    let effective = derive_effective_status(stored_status, current.3, current.4, now);
    let start_anchor = req.starts_at.unwrap_or(now);

    let window = compute_license_window(
        start_anchor,
        current.3,
        Some(effective),
        plan.5 as u32,
        plan.6 as u32,
        plan.7 as i64,
    );
    let (base_minor, gst_minor, _) = compute_plan_amount(plan.2, plan.3, plan.4);
    let is_comp = req.is_comp.unwrap_or(false);
    let discount_minor = if is_comp {
        base_minor
    } else {
        req.discount_minor.unwrap_or(0).clamp(0, base_minor)
    };
    let total_minor = (base_minor - discount_minor + gst_minor).max(0);
    let payment_mode = if is_comp {
        Some("ADMIN_COMP".to_string())
    } else {
        req.payment_mode.as_deref().map(|s| s.trim().to_ascii_uppercase())
    };
    let payment_ref = req
        .payment_reference
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_uppercase());

    if let Some(ref pref) = payment_ref {
        let dup: Option<(Uuid,)> = sqlx::query_as(
            "SELECT id FROM license_transactions WHERE upper(payment_reference) = $1 AND is_voided = FALSE AND action IN ('ACTIVATE', 'RENEW')",
        )
        .bind(pref)
        .fetch_optional(&mut *tx)
        .await?;
        if dup.is_some() {
            return Err(AppError::conflict(
                "DUPLICATE_PAYMENT_REFERENCE",
                format!("Payment reference '{pref}' is already recorded on an active transaction."),
            ));
        }
    }

    let receipt_no = next_receipt_number(&mut tx, now).await?;
    let next_ver = current.5 + 1;

    sqlx::query(
        r#"
        UPDATE outlet_licenses
        SET plan_id = $2, status = 'ACTIVE', starts_at = $3, valid_until = $4, grace_until = $5,
            license_version = $6, suspended_reason = NULL, updated_by = $7
        WHERE id = $1
        "#,
    )
    .bind(current.0)
    .bind(plan.0)
    .bind(window.starts_at)
    .bind(window.valid_until)
    .bind(window.grace_until)
    .bind(next_ver)
    .bind(admin.0.user_id)
    .execute(&mut *tx)
    .await?;

    let tx_id = new_id();
    sqlx::query(
        r#"
        INSERT INTO license_transactions
          (id, tenant_id, outlet_id, outlet_license_id, plan_id, action, paid_months, bonus_months,
           base_amount_minor, discount_minor, gst_amount_minor, total_amount_minor, is_comp,
           payment_mode, payment_reference, receipt_number, prev_valid_until, new_valid_until, notes, performed_by)
        VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
        "#,
    )
    .bind(tx_id)
    .bind(current.1)
    .bind(outlet_id)
    .bind(current.0)
    .bind(plan.0)
    .bind(action)
    .bind(plan.5)
    .bind(plan.6)
    .bind(base_minor)
    .bind(discount_minor)
    .bind(gst_minor)
    .bind(total_minor)
    .bind(is_comp)
    .bind(payment_mode.as_deref())
    .bind(payment_ref.as_deref())
    .bind(&receipt_no)
    .bind(current.3)
    .bind(window.valid_until)
    .bind(req.notes.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(admin.0.user_id)
    .execute(&mut *tx)
    .await?;

    let updated_license = fetch_outlet_license(&mut tx, outlet_id).await?.into_summary(now);

    record_audit(
        &mut tx,
        Some(current.1),
        Some(outlet_id),
        Some(admin.0.user_id),
        Some(admin.0.role.as_str()),
        if action == "ACTIVATE" { "LICENSE_ACTIVATE" } else { "LICENSE_RENEW" },
        "outlet_license",
        Some(current.0),
        serde_json::json!({
            "plan_code": req.plan_code,
            "receipt_number": receipt_no,
            "discount_minor": discount_minor,
            "is_comp": is_comp,
            "total_amount_minor": total_minor,
            "total_months": window.total_months,
            "new_valid_until": window.valid_until,
        }),
        ip.as_deref(),
    )
    .await?;

    let body = serde_json::json!({
        "transaction_id": tx_id,
        "receipt_number": receipt_no,
        "total_months_added": window.total_months,
        "license": updated_license,
    });

    if let Some(ref k) = idem_key {
        store_idempotency(&mut tx, k, Some(admin.0.user_id), &endpoint, &req_hash, 200, &body).await?;
    }
    tx.commit().await?;
    state.notify_outlet(outlet_id, "LICENSE_UPDATED");

    Ok((StatusCode::OK, Json(body)))
}

pub async fn activate_license(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<ActivateOrRenewRequest>,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    apply_plan_activation_or_renewal(&state, &headers, &admin, outlet_id, "ACTIVATE", &req).await
}

pub async fn renew_license(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<ActivateOrRenewRequest>,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    apply_plan_activation_or_renewal(&state, &headers, &admin, outlet_id, "RENEW", &req).await
}

pub async fn extend_license_days(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<ExtendDaysRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if !(1..=365).contains(&req.days) {
        return Err(AppError::bad_request("INVALID_DAYS", "Extension days must be between 1 and 365"));
    }
    if req.reason.trim().is_empty() {
        return Err(AppError::bad_request("REASON_REQUIRED", "A reason is required for manual day extensions"));
    }
    let now = Utc::now();
    let mut tx = begin_admin_tx(&state.db).await?;
    let current: (Uuid, Uuid, Option<Uuid>, Option<DateTime<Utc>>, i64) = sqlx::query_as(
        "SELECT id, tenant_id, plan_id, valid_until, license_version FROM outlet_licenses WHERE outlet_id = $1 FOR UPDATE",
    )
    .bind(outlet_id)
    .fetch_one(&mut *tx)
    .await?;

    let base = match current.3 {
        Some(v) if v > now => v,
        _ => now,
    };
    let grace_days: i64 = match current.2 {
        Some(pid) => sqlx::query_scalar::<_, i16>("SELECT grace_days FROM license_plans WHERE id = $1")
            .bind(pid)
            .fetch_optional(&mut *tx)
            .await?
            .map(i64::from)
            .unwrap_or(7),
        None => 7,
    };
    let new_valid = base + Duration::days(req.days);
    let new_grace = new_valid + Duration::days(grace_days);
    let next_ver = current.4 + 1;

    sqlx::query(
        "UPDATE outlet_licenses SET status = 'ACTIVE', starts_at = COALESCE(starts_at, $2), valid_until = $3, grace_until = $4, license_version = $5, suspended_reason = NULL, updated_by = $6 WHERE id = $1",
    )
    .bind(current.0)
    .bind(now)
    .bind(new_valid)
    .bind(new_grace)
    .bind(next_ver)
    .bind(admin.0.user_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO license_transactions
          (id, tenant_id, outlet_id, outlet_license_id, plan_id, action, extra_days, prev_valid_until, new_valid_until, notes, performed_by)
        VALUES
          ($1, $2, $3, $4, $5, 'EXTEND_DAYS', $6, $7, $8, $9, $10)
        "#,
    )
    .bind(new_id())
    .bind(current.1)
    .bind(outlet_id)
    .bind(current.0)
    .bind(current.2)
    .bind(req.days as i32)
    .bind(current.3)
    .bind(new_valid)
    .bind(req.reason.trim())
    .bind(admin.0.user_id)
    .execute(&mut *tx)
    .await?;

    let updated = fetch_outlet_license(&mut tx, outlet_id).await?.into_summary(now);
    record_audit(
        &mut tx,
        Some(current.1),
        Some(outlet_id),
        Some(admin.0.user_id),
        Some(admin.0.role.as_str()),
        "LICENSE_EXTEND_DAYS",
        "outlet_license",
        Some(current.0),
        serde_json::json!({ "days": req.days, "reason": req.reason.trim(), "new_valid_until": new_valid }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "LICENSE_UPDATED");

    Ok(Json(serde_json::json!({ "license": updated })))
}

pub async fn suspend_license(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<SuspendRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if req.reason.trim().is_empty() {
        return Err(AppError::bad_request("REASON_REQUIRED", "A suspension reason is required"));
    }
    let now = Utc::now();
    let mut tx = begin_admin_tx(&state.db).await?;
    let current: (Uuid, Uuid, Option<Uuid>, Option<DateTime<Utc>>, i64) = sqlx::query_as(
        "SELECT id, tenant_id, plan_id, valid_until, license_version FROM outlet_licenses WHERE outlet_id = $1 FOR UPDATE",
    )
    .bind(outlet_id)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        "UPDATE outlet_licenses SET status = 'SUSPENDED', suspended_reason = $2, license_version = $3, updated_by = $4 WHERE id = $1",
    )
    .bind(current.0)
    .bind(req.reason.trim())
    .bind(current.4 + 1)
    .bind(admin.0.user_id)
    .execute(&mut *tx)
    .await?;

    // Revoke any unused ACTIVE Sync Codes so leaked codes cannot resurrect after reactivation
    sqlx::query(
        "UPDATE sync_codes SET status = 'REVOKED', revoked_at = now(), revoked_by = $2, revoked_reason = 'Outlet license suspended' WHERE outlet_id = $1 AND status = 'ACTIVE'",
    )
    .bind(outlet_id)
    .bind(admin.0.user_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "INSERT INTO license_transactions (id, tenant_id, outlet_id, outlet_license_id, plan_id, action, prev_valid_until, new_valid_until, notes, performed_by) VALUES ($1, $2, $3, $4, $5, 'SUSPEND', $6, $6, $7, $8)",
    )
    .bind(new_id())
    .bind(current.1)
    .bind(outlet_id)
    .bind(current.0)
    .bind(current.2)
    .bind(current.3)
    .bind(req.reason.trim())
    .bind(admin.0.user_id)
    .execute(&mut *tx)
    .await?;

    let updated = fetch_outlet_license(&mut tx, outlet_id).await?.into_summary(now);
    record_audit(
        &mut tx,
        Some(current.1),
        Some(outlet_id),
        Some(admin.0.user_id),
        Some(admin.0.role.as_str()),
        "LICENSE_SUSPEND",
        "outlet_license",
        Some(current.0),
        serde_json::json!({ "reason": req.reason.trim() }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "LICENSE_UPDATED");

    Ok(Json(serde_json::json!({ "license": updated })))
}

pub async fn reactivate_license(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let now = Utc::now();
    let mut tx = begin_admin_tx(&state.db).await?;
    let current: (Uuid, Uuid, Option<Uuid>, Option<DateTime<Utc>>, i64) = sqlx::query_as(
        "SELECT id, tenant_id, plan_id, valid_until, license_version FROM outlet_licenses WHERE outlet_id = $1 FOR UPDATE",
    )
    .bind(outlet_id)
    .fetch_one(&mut *tx)
    .await?;

    let next_status = match current.3 {
        Some(v) if v > now => "ACTIVE",
        Some(_) => "EXPIRED",
        None => "PENDING_ACTIVATION",
    };

    sqlx::query(
        "UPDATE outlet_licenses SET status = $2::license_status, suspended_reason = NULL, license_version = $3, updated_by = $4 WHERE id = $1",
    )
    .bind(current.0)
    .bind(next_status)
    .bind(current.4 + 1)
    .bind(admin.0.user_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "INSERT INTO license_transactions (id, tenant_id, outlet_id, outlet_license_id, plan_id, action, prev_valid_until, new_valid_until, performed_by) VALUES ($1, $2, $3, $4, $5, 'REACTIVATE', $6, $6, $7)",
    )
    .bind(new_id())
    .bind(current.1)
    .bind(outlet_id)
    .bind(current.0)
    .bind(current.2)
    .bind(current.3)
    .bind(admin.0.user_id)
    .execute(&mut *tx)
    .await?;

    let updated = fetch_outlet_license(&mut tx, outlet_id).await?.into_summary(now);
    record_audit(
        &mut tx,
        Some(current.1),
        Some(outlet_id),
        Some(admin.0.user_id),
        Some(admin.0.role.as_str()),
        "LICENSE_REACTIVATE",
        "outlet_license",
        Some(current.0),
        serde_json::json!({ "restored_status": next_status }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "LICENSE_UPDATED");

    Ok(Json(serde_json::json!({ "license": updated })))
}

pub async fn create_sync_code_for_outlet(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<AdminCreateSyncCodeRequest>,
) -> AppResult<(StatusCode, Json<CreatedSyncCodeResponse>)> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let tenant_id: Uuid = sqlx::query_scalar("SELECT tenant_id FROM outlets WHERE id = $1")
        .bind(outlet_id)
        .fetch_one(&mut *tx)
        .await?;
    let _lock: (Uuid,) = sqlx::query_as("SELECT id FROM outlet_licenses WHERE outlet_id = $1 FOR UPDATE")
        .bind(outlet_id)
        .fetch_one(&mut *tx)
        .await?;

    let lic = fetch_outlet_license(&mut tx, outlet_id).await?.into_summary(Utc::now());
    if !lic.allows_pos_access {
        return Err(AppError::forbidden(
            "LICENSE_NOT_ACTIVE",
            "Activate the outlet license before generating a Sync Code",
        ));
    }

    let active_master: Option<(Uuid, String, String)> = sqlx::query_as(
        "SELECT id, device_code, device_name FROM devices WHERE outlet_id = $1 AND role = 'MASTER_PC' AND status = 'ACTIVE'",
    )
    .bind(outlet_id)
    .fetch_optional(&mut *tx)
    .await?;

    let replace_existing = req.replace_existing_master.unwrap_or(false);
    let (is_transfer, replaces_device_id) = match active_master {
        Some((master_id, master_code, master_name)) => {
            if !replace_existing {
                return Err(AppError::conflict(
                    "MASTER_ALREADY_ACTIVE",
                    format!(
                        "Master Station {master_code} ({master_name}) is already active for this outlet. Use Transfer Master Station to replace it safely."
                    ),
                ));
            }
            (true, Some(master_id))
        }
        None => (false, None),
    };

    sqlx::query(
        "UPDATE sync_codes SET status = 'EXPIRED' WHERE outlet_id = $1 AND status = 'ACTIVE' AND expires_at <= now()",
    )
    .bind(outlet_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "UPDATE sync_codes SET status = 'REVOKED', revoked_at = now(), revoked_by = $2, revoked_reason = $3 WHERE outlet_id = $1 AND status = 'ACTIVE'",
    )
    .bind(outlet_id)
    .bind(admin.0.user_id)
    .bind(if is_transfer {
        "Superseded by admin Master transfer code"
    } else {
        "Superseded by admin Sync Code"
    })
    .execute(&mut *tx)
    .await?;

    let terminal_name = req.terminal_name.trim().to_string();
    if terminal_name.chars().count() < 2 || terminal_name.chars().count() > 80 {
        return Err(AppError::bad_request(
            "INVALID_TERMINAL_NAME",
            "Terminal name must be between 2 and 80 characters.",
        ));
    }

    let ttl_mins = req.ttl_minutes.unwrap_or(15).clamp(5, 1440);
    let raw_code = generate_sync_code();
    let code_hash = hash_sync_code(&raw_code);
    let masked = mask_sync_code(&raw_code);
    let id = new_id();
    let id_str = id.simple().to_string();
    let assigned_device_code = format!("POS-M-{}", &id_str[id_str.len() - 5..].to_ascii_uppercase());
    let expires_at = Utc::now() + Duration::minutes(ttl_mins);

    sqlx::query(
        r#"
        INSERT INTO sync_codes
          (id, tenant_id, outlet_id, code_hash, code_masked, status, expires_at, created_by,
           assigned_device_code, assigned_device_name, is_transfer, replaces_device_id)
        VALUES
          ($1, $2, $3, $4, $5, 'ACTIVE', $6, $7, $8, $9, $10, $11)
        "#,
    )
    .bind(id)
    .bind(tenant_id)
    .bind(outlet_id)
    .bind(&code_hash)
    .bind(&masked)
    .bind(expires_at)
    .bind(admin.0.user_id)
    .bind(&assigned_device_code)
    .bind(&terminal_name)
    .bind(is_transfer)
    .bind(replaces_device_id)
    .execute(&mut *tx)
    .await?;

    record_audit(
        &mut tx,
        Some(tenant_id),
        Some(outlet_id),
        Some(admin.0.user_id),
        Some(admin.0.role.as_str()),
        if is_transfer {
            "ADMIN_SYNC_CODE_TRANSFER_CREATE"
        } else {
            "ADMIN_SYNC_CODE_CREATE"
        },
        "sync_code",
        Some(id),
        serde_json::json!({
            "masked": masked,
            "device_code": assigned_device_code,
            "device_name": terminal_name,
            "is_transfer": is_transfer,
            "replaces_device_id": replaces_device_id,
        }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;

    let qr_payload = serde_json::json!({
        "api": state.config.public_api_url,
        "code": raw_code,
        "outlet_id": outlet_id,
        "device_code": assigned_device_code,
        "device_name": terminal_name,
        "role": "MASTER_PC",
        "transfer": is_transfer,
    })
    .to_string();

    Ok((
        StatusCode::CREATED,
        Json(CreatedSyncCodeResponse {
            id,
            outlet_id,
            code: raw_code,
            code_masked: masked,
            device_code: assigned_device_code,
            device_name: terminal_name,
            role: "MASTER_PC".to_string(),
            is_transfer,
            replaces_device_id,
            qr_payload,
            expires_at,
        }),
    ))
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

pub async fn revoke_device(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Path(device_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let row: Option<(Uuid, Uuid)> = sqlx::query_as(
        "UPDATE devices SET status = 'REVOKED', revoked_at = now(), revoked_reason = 'Revoked by platform admin' WHERE id = $1 AND status = 'ACTIVE' RETURNING tenant_id, outlet_id",
    )
    .bind(device_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((tenant_id, outlet_id)) = row else {
        return Err(AppError::not_found("DEVICE_NOT_FOUND", "Active device not found"));
    };
    sqlx::query(
        "UPDATE sync_codes SET status = 'REVOKED', revoked_at = now(), revoked_by = $2, revoked_reason = 'Target Master Station revoked' WHERE replaces_device_id = $1 AND status = 'ACTIVE'",
    )
    .bind(device_id)
    .bind(admin.0.user_id)
    .execute(&mut *tx)
    .await?;
    record_audit(
        &mut tx,
        Some(tenant_id),
        Some(outlet_id),
        Some(admin.0.user_id),
        Some(admin.0.role.as_str()),
        "ADMIN_DEVICE_REVOKE",
        "device",
        Some(device_id),
        serde_json::json!({}),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "DEVICE_REVOKED");
    Ok(StatusCode::NO_CONTENT)
}

pub async fn list_audit_logs(
    State(state): State<AppState>,
    _admin: AdminUser,
) -> AppResult<Json<Vec<AuditLogDto>>> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let logs = sqlx::query_as::<_, AuditLogDto>(
        r#"
        SELECT id, tenant_id, outlet_id, actor_user_id, actor_role, action, entity_type, entity_id, metadata_json, ip_address, created_at
        FROM audit_logs
        ORDER BY created_at DESC
        LIMIT 200
        "#,
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(logs))
}

#[derive(Debug, Serialize, FromRow)]
pub struct PairingAttemptDto {
    pub id: Uuid,
    pub ip_address: String,
    pub code_prefix: Option<String>,
    pub outcome: String,
    pub attempted_at: DateTime<Utc>,
}

pub async fn list_pairing_attempts(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<PairingAttemptDto>>> {
    let rows = sqlx::query_as::<_, PairingAttemptDto>(
        r#"
        SELECT id, ip_address, code_prefix, outcome, attempted_at
        FROM sync_code_attempts
        WHERE outlet_id = $1
        ORDER BY attempted_at DESC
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
        SELECT id, tenant_id, outlet_id, actor_user_id, actor_role, action, entity_type, entity_id, metadata_json, ip_address, created_at
        FROM audit_logs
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

pub async fn bulk_license(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Json(req): Json<BulkLicenseRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if req.outlet_ids.is_empty() || req.outlet_ids.len() > 50 {
        return Err(AppError::bad_request(
            "INVALID_BULK_COUNT",
            "Select between 1 and 50 outlets for bulk activation/renewal.",
        ));
    }
    let now = Utc::now();
    let ip = extract_client_ip(&headers);
    let is_comp = req.is_comp.unwrap_or(false);
    let payment_mode = if is_comp {
        Some("ADMIN_COMP".to_string())
    } else {
        req.payment_mode.as_deref().map(|s| s.trim().to_ascii_uppercase())
    };
    let shared_ref = req
        .payment_reference
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_uppercase());

    let mut tx = begin_admin_tx(&state.db).await?;
    let plan: (Uuid, String, i64, bool, i32, i16, i16, i16) = sqlx::query_as(
        "SELECT id, name, price_minor, is_tax_applicable, gst_rate_bps, paid_months, bonus_months, grace_days FROM license_plans WHERE code = $1 AND is_active = TRUE",
    )
    .bind(req.plan_code.trim().to_ascii_uppercase())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::bad_request("INVALID_PLAN", "Selected plan not found or inactive"))?;

    let (base_minor, gst_minor, _) = compute_plan_amount(plan.2, plan.3, plan.4);
    let discount_minor = if is_comp {
        base_minor
    } else {
        req.discount_per_outlet_minor.unwrap_or(0).clamp(0, base_minor)
    };
    let total_minor = (base_minor - discount_minor + gst_minor).max(0);
    let mut processed = Vec::with_capacity(req.outlet_ids.len());

    for (idx, outlet_id) in req.outlet_ids.iter().copied().enumerate() {
        let current: (Uuid, Uuid, String, Option<DateTime<Utc>>, Option<DateTime<Utc>>, i64) =
            sqlx::query_as(
                "SELECT id, tenant_id, status::text, valid_until, grace_until, license_version FROM outlet_licenses WHERE outlet_id = $1 FOR UPDATE",
            )
            .bind(outlet_id)
            .fetch_one(&mut *tx)
            .await?;

        let stored_status = parse_license_status(&current.2);
        let effective = derive_effective_status(stored_status, current.3, current.4, now);
        let action = if current.3.is_none() { "ACTIVATE" } else { "RENEW" };
        let window = compute_license_window(
            now,
            current.3,
            Some(effective),
            plan.5 as u32,
            plan.6 as u32,
            plan.7 as i64,
        );
        let receipt_no = next_receipt_number(&mut tx, now).await?;
        let item_ref = shared_ref.as_ref().map(|r| {
            if req.outlet_ids.len() == 1 {
                r.clone()
            } else {
                format!("{r}-{}", idx + 1)
            }
        });

        sqlx::query(
            "UPDATE outlet_licenses SET plan_id = $2, status = 'ACTIVE', starts_at = $3, valid_until = $4, grace_until = $5, license_version = $6, suspended_reason = NULL, updated_by = $7 WHERE id = $1",
        )
        .bind(current.0)
        .bind(plan.0)
        .bind(window.starts_at)
        .bind(window.valid_until)
        .bind(window.grace_until)
        .bind(current.5 + 1)
        .bind(admin.0.user_id)
        .execute(&mut *tx)
        .await?;

        let tx_id = new_id();
        sqlx::query(
            r#"
            INSERT INTO license_transactions
              (id, tenant_id, outlet_id, outlet_license_id, plan_id, action, paid_months, bonus_months,
               base_amount_minor, discount_minor, gst_amount_minor, total_amount_minor, is_comp,
               payment_mode, payment_reference, receipt_number, prev_valid_until, new_valid_until, notes, performed_by)
            VALUES
              ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
            "#,
        )
        .bind(tx_id)
        .bind(current.1)
        .bind(outlet_id)
        .bind(current.0)
        .bind(plan.0)
        .bind(action)
        .bind(plan.5)
        .bind(plan.6)
        .bind(base_minor)
        .bind(discount_minor)
        .bind(gst_minor)
        .bind(total_minor)
        .bind(is_comp)
        .bind(payment_mode.as_deref())
        .bind(item_ref.as_deref())
        .bind(&receipt_no)
        .bind(current.3)
        .bind(window.valid_until)
        .bind(req.notes.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .bind(admin.0.user_id)
        .execute(&mut *tx)
        .await?;

        record_audit(
            &mut tx,
            Some(current.1),
            Some(outlet_id),
            Some(admin.0.user_id),
            Some(admin.0.role.as_str()),
            "LICENSE_BULK_APPLY",
            "outlet_license",
            Some(current.0),
            serde_json::json!({ "plan_code": req.plan_code, "receipt_number": receipt_no, "total_amount_minor": total_minor }),
            ip.as_deref(),
        )
        .await?;
        processed.push(serde_json::json!({ "outlet_id": outlet_id, "receipt_number": receipt_no, "valid_until": window.valid_until }));
    }

    tx.commit().await?;
    for oid in &req.outlet_ids {
        state.notify_outlet(*oid, "LICENSE_UPDATED");
    }
    Ok(Json(serde_json::json!({ "count": processed.len(), "results": processed })))
}

pub async fn void_license_transaction(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Path(tx_id): Path<Uuid>,
    Json(req): Json<VoidTransactionRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if req.reason.trim().len() < 3 {
        return Err(AppError::bad_request("REASON_REQUIRED", "A clear void reason is required."));
    }
    let now = Utc::now();
    let mut tx = begin_admin_tx(&state.db).await?;

    let orig: (Uuid, Uuid, Uuid, Option<Uuid>, String, bool, Option<DateTime<Utc>>, Option<DateTime<Utc>>) =
        sqlx::query_as(
            r#"
            SELECT tenant_id, outlet_id, outlet_license_id, plan_id, action, is_voided, prev_valid_until, new_valid_until
            FROM license_transactions
            WHERE id = $1
            FOR UPDATE
            "#,
        )
        .bind(tx_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::not_found("TX_NOT_FOUND", "License transaction not found"))?;

    if orig.5 {
        return Err(AppError::conflict("ALREADY_VOIDED", "This transaction has already been voided."));
    }
    if !matches!(orig.4.as_str(), "ACTIVATE" | "RENEW" | "EXTEND_DAYS") {
        return Err(AppError::bad_request("CANNOT_VOID", "Only ACTIVATE, RENEW, or EXTEND_DAYS transactions can be voided."));
    }

    let lic: (i64,) = sqlx::query_as("SELECT license_version FROM outlet_licenses WHERE id = $1 FOR UPDATE")
        .bind(orig.2)
        .fetch_one(&mut *tx)
        .await?;

    sqlx::query("UPDATE license_transactions SET is_voided = TRUE, voided_at = now(), voided_by = $2, void_reason = $3 WHERE id = $1")
        .bind(tx_id)
        .bind(admin.0.user_id)
        .bind(req.reason.trim())
        .execute(&mut *tx)
        .await?;

    let restored_status = match orig.6 {
        Some(v) if v > now => "ACTIVE",
        Some(_) => "EXPIRED",
        None => "PENDING_ACTIVATION",
    };
    let restored_grace = orig.6.map(|v| v + Duration::days(7));

    sqlx::query(
        "UPDATE outlet_licenses SET status = $2::license_status, valid_until = $3, grace_until = $4, license_version = $5, updated_by = $6 WHERE id = $1",
    )
    .bind(orig.2)
    .bind(restored_status)
    .bind(orig.6)
    .bind(restored_grace)
    .bind(lic.0 + 1)
    .bind(admin.0.user_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO license_transactions
          (id, tenant_id, outlet_id, outlet_license_id, plan_id, action, prev_valid_until, new_valid_until, notes, performed_by, voids_tx_id)
        VALUES
          ($1, $2, $3, $4, $5, 'VOID', $6, $7, $8, $9, $10)
        "#,
    )
    .bind(new_id())
    .bind(orig.0)
    .bind(orig.1)
    .bind(orig.2)
    .bind(orig.3)
    .bind(orig.7)
    .bind(orig.6)
    .bind(req.reason.trim())
    .bind(admin.0.user_id)
    .bind(tx_id)
    .execute(&mut *tx)
    .await?;

    let updated = fetch_outlet_license(&mut tx, orig.1).await?.into_summary(now);
    record_audit(
        &mut tx,
        Some(orig.0),
        Some(orig.1),
        Some(admin.0.user_id),
        Some(admin.0.role.as_str()),
        "LICENSE_TX_VOID",
        "license_transaction",
        Some(tx_id),
        serde_json::json!({ "reason": req.reason.trim(), "restored_valid_until": orig.6 }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(orig.1, "LICENSE_UPDATED");

    Ok(Json(serde_json::json!({ "license": updated })))
}

pub async fn list_all_payment_requests(
    State(state): State<AppState>,
    _admin: AdminUser,
) -> AppResult<Json<Vec<PaymentRequestDto>>> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let rows = sqlx::query_as::<_, PaymentRequestDto>(
        r#"
        SELECT
          pr.id, pr.outlet_id, o.trade_name AS outlet_name, t.display_name AS tenant_name,
          lp.code AS plan_code, lp.name AS plan_name,
          pr.payment_mode, pr.payment_reference, pr.amount_minor, pr.notes,
          pr.status, pr.rejection_reason, pr.created_at
        FROM license_payment_requests pr
        JOIN outlets o ON o.id = pr.outlet_id
        JOIN tenants t ON t.id = pr.tenant_id
        JOIN license_plans lp ON lp.id = pr.plan_id
        ORDER BY CASE WHEN pr.status = 'PENDING' THEN 0 ELSE 1 END, pr.created_at DESC
        LIMIT 100
        "#,
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn approve_payment_request(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Path(req_id): Path<Uuid>,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let pr: (Uuid, String, String, String, Option<String>, String) = sqlx::query_as(
        r#"
        SELECT pr.outlet_id, lp.code, pr.payment_mode, pr.payment_reference, pr.notes, pr.status
        FROM license_payment_requests pr
        JOIN license_plans lp ON lp.id = pr.plan_id
        WHERE pr.id = $1
        FOR UPDATE OF pr
        "#,
    )
    .bind(req_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("REQUEST_NOT_FOUND", "Payment request not found"))?;
    if pr.5 != "PENDING" {
        return Err(AppError::conflict("ALREADY_REVIEWED", "This payment request has already been reviewed."));
    }
    let has_prev: Option<DateTime<Utc>> =
        sqlx::query_scalar("SELECT valid_until FROM outlet_licenses WHERE outlet_id = $1")
            .bind(pr.0)
            .fetch_one(&mut *tx)
            .await?;
    tx.commit().await?;

    let action = if has_prev.is_none() { "ACTIVATE" } else { "RENEW" };
    let (status, Json(res_json)) = apply_plan_activation_or_renewal(
        &state,
        &headers,
        &admin,
        pr.0,
        action,
        &ActivateOrRenewRequest {
            plan_code: pr.1,
            payment_mode: Some(pr.2),
            payment_reference: Some(pr.3),
            discount_minor: None,
            is_comp: Some(false),
            starts_at: None,
            notes: pr.4,
        },
    )
    .await?;

    let tx_id: Option<Uuid> = res_json
        .get("transaction_id")
        .and_then(|v| v.as_str())
        .and_then(|s| Uuid::parse_str(s).ok());

    sqlx::query(
        "UPDATE license_payment_requests SET status = 'APPROVED', reviewed_by = $2, reviewed_at = now(), license_tx_id = $3 WHERE id = $1",
    )
    .bind(req_id)
    .bind(admin.0.user_id)
    .bind(tx_id)
    .execute(&state.db)
    .await?;

    Ok((status, Json(res_json)))
}

pub async fn reject_payment_request(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Path(req_id): Path<Uuid>,
    Json(req): Json<RejectPaymentRequest>,
) -> AppResult<StatusCode> {
    if req.reason.trim().len() < 3 {
        return Err(AppError::bad_request("REASON_REQUIRED", "A rejection reason is required."));
    }
    let mut tx = begin_admin_tx(&state.db).await?;
    let row: Option<(Uuid, Uuid)> = sqlx::query_as(
        "UPDATE license_payment_requests SET status = 'REJECTED', reviewed_by = $2, reviewed_at = now(), rejection_reason = $3 WHERE id = $1 AND status = 'PENDING' RETURNING tenant_id, outlet_id",
    )
    .bind(req_id)
    .bind(admin.0.user_id)
    .bind(req.reason.trim())
    .fetch_optional(&mut *tx)
    .await?;
    let Some((tenant_id, outlet_id)) = row else {
        return Err(AppError::not_found("REQUEST_NOT_FOUND", "Pending payment request not found"));
    };
    record_audit(
        &mut tx,
        Some(tenant_id),
        Some(outlet_id),
        Some(admin.0.user_id),
        Some(admin.0.role.as_str()),
        "PAYMENT_REQUEST_REJECT",
        "license_payment_request",
        Some(req_id),
        serde_json::json!({ "reason": req.reason.trim() }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
