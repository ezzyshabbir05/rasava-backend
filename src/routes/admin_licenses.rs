use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::auth::{extract_client_ip, extract_idempotency_key, hash_json_payload, AdminUser};
use crate::db::{
    begin_admin_tx, lookup_idempotency, next_receipt_number, record_audit, store_idempotency,
};
use crate::domain::pricing::{compute_license_window, compute_plan_amount, derive_effective_status};
use crate::domain::new_id;
use crate::error::{AppError, AppResult};
use crate::services::licensing::{fetch_outlet_license, parse_license_status};
use crate::state::AppState;

#[derive(sqlx::FromRow)]
struct LicenseLockRow {
    id: Uuid,
    tenant_id: Uuid,
    status: String,
    valid_until: Option<DateTime<Utc>>,
    grace_until: Option<DateTime<Utc>>,
    license_version: i64,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct ActivateOrRenewRequest {
    pub plan_code: String, // "MONTHLY" | "QUARTERLY" | "YEARLY"
    pub payment_mode: Option<String>,
    pub payment_reference: Option<String>,
    pub discount_minor: Option<i64>,
    pub is_complimentary: Option<bool>,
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
    pub is_complimentary: Option<bool>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct VoidTransactionRequest {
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

fn normalize_payment_mode(
    raw: Option<&str>,
    is_complimentary: bool,
    allowed_modes: &[String],
) -> AppResult<Option<String>> {
    if is_complimentary {
        return Ok(Some("ADMIN_COMP".to_string()));
    }
    let Some(mode) = raw.map(|s| s.trim().to_ascii_uppercase()).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if !allowed_modes.iter().any(|m| m.eq_ignore_ascii_case(&mode)) {
        return Err(AppError::bad_request(
            "INVALID_PAYMENT_MODE",
            format!(
                "Unsupported payment mode '{mode}'. Allowed: {}.",
                allowed_modes.join(", ")
            ),
        ));
    }
    Ok(Some(mode))
}

fn dedup_preserve_order(ids: &[Uuid]) -> Vec<Uuid> {
    let mut seen = std::collections::HashSet::with_capacity(ids.len());
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        if seen.insert(*id) {
            out.push(*id);
        }
    }
    out
}

pub(crate) async fn apply_plan_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    admin: &AdminUser,
    ip: Option<&str>,
    outlet_id: Uuid,
    action: &'static str,
    req: &ActivateOrRenewRequest,
    now: DateTime<Utc>,
) -> AppResult<serde_json::Value> {
    let is_complimentary = req.is_complimentary.unwrap_or(false);
    if is_complimentary && !admin.0.role.is_super_admin() {
        return Err(AppError::forbidden(
            "SUPER_ADMIN_REQUIRED",
            "Only Super Admin can issue complimentary licenses.",
        ));
    }

    let plan: (Uuid, String, i64, i32, i32, i16) = sqlx::query_as(
        r#"
        SELECT id, name, price_minor, gst_rate_bps, duration_days, grace_days
        FROM license_plans
        WHERE code = $1 AND is_active = TRUE
        "#,
    )
    .bind(req.plan_code.trim().to_ascii_uppercase())
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| AppError::bad_request("INVALID_PLAN", "Selected license plan was not found or is inactive"))?;

    // Lock the outlet_licenses row to eliminate race conditions on concurrent renewals.
    let current = sqlx::query_as::<_, LicenseLockRow>(
        r#"
        SELECT id, tenant_id, status::text AS status, valid_until, grace_until, license_version
        FROM outlet_licenses
        WHERE outlet_id = $1
        FOR UPDATE
        "#,
    )
    .bind(outlet_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| AppError::not_found("OUTLET_NOT_FOUND", "Outlet license record not found"))?;
    let current = (current.id, current.tenant_id, current.status, current.valid_until, current.grace_until, current.license_version);

    let stored_status = parse_license_status(&current.2);
    let effective = derive_effective_status(stored_status, current.3, current.4, now);
    let start_anchor = req.starts_at.unwrap_or(now);

    let window = compute_license_window(
        start_anchor,
        current.3,
        Some(effective),
        plan.4 as i64,
        plan.5 as i64,
    );
    let (base_minor, gst_minor, _) = compute_plan_amount(plan.2, plan.3);
    let discount_minor = if is_complimentary {
        base_minor
    } else {
        req.discount_minor.unwrap_or(0).clamp(0, base_minor)
    };
    let total_minor = (base_minor - discount_minor + gst_minor).max(0);
    let allowed_modes: Vec<String> = sqlx::query_scalar::<_, serde_json::Value>(
        "SELECT value FROM platform_rules WHERE rule_key = 'licensing.payment_modes'",
    )
    .fetch_optional(&mut **tx)
    .await?
    .and_then(|v| serde_json::from_value(v).ok())
    .unwrap_or_else(|| {
        vec![
            "UPI".into(),
            "NEFT".into(),
            "IMPS".into(),
            "CARD".into(),
            "CASH".into(),
            "RAZORPAY".into(),
            "ADMIN_COMP".into(),
        ]
    });
    let payment_mode = normalize_payment_mode(req.payment_mode.as_deref(), is_complimentary, &allowed_modes)?;
    let payment_ref = req
        .payment_reference
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_uppercase());

    if let Some(ref pref) = payment_ref {
        let dup: Option<(Uuid,)> = sqlx::query_as(
            "SELECT id FROM payment_batches WHERE upper(payment_reference) = $1 AND is_voided = FALSE",
        )
        .bind(pref)
        .fetch_optional(&mut **tx)
        .await?;
        if dup.is_some() {
            return Err(AppError::conflict(
                "DUPLICATE_PAYMENT_REFERENCE",
                format!("Payment reference '{pref}' is already recorded on an active payment batch."),
            ));
        }
    }

    let notes_clean = req.notes.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let batch_id = if payment_ref.is_some() || payment_mode.is_some() {
        let bid = new_id();
        sqlx::query(
            r#"
            INSERT INTO payment_batches (id, tenant_id, payment_mode, payment_reference, total_amount_minor, outlet_count, notes, performed_by_user_id)
            VALUES ($1, $2, $3, $4, $5, 1, $6, $7)
            "#,
        )
        .bind(bid)
        .bind(current.1)
        .bind(payment_mode.as_deref())
        .bind(payment_ref.as_deref())
        .bind(total_minor)
        .bind(notes_clean)
        .bind(admin.0.user_id)
        .execute(&mut **tx)
        .await?;
        Some(bid)
    } else {
        None
    };

    let receipt_no = next_receipt_number(tx, now).await?;
    let next_ver = current.5 + 1;

    sqlx::query(
        r#"
        UPDATE outlet_licenses
        SET plan_id = $2, status = 'ACTIVE', starts_at = $3, valid_until = $4, grace_until = $5,
            license_version = $6, suspended_reason = NULL, updated_by_user_id = $7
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
    .execute(&mut **tx)
    .await?;

    let tx_id = new_id();
    sqlx::query(
        r#"
        INSERT INTO license_transactions
          (id, tenant_id, outlet_id, outlet_license_id, payment_batch_id, plan_id, action, duration_days,
           base_amount_minor, discount_minor, gst_amount_minor, total_amount_minor, is_complimentary,
           payment_mode, payment_reference, receipt_number, prev_valid_until, new_valid_until, notes, performed_by_user_id)
        VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
        "#,
    )
    .bind(tx_id)
    .bind(current.1)
    .bind(outlet_id)
    .bind(current.0)
    .bind(batch_id)
    .bind(plan.0)
    .bind(action)
    .bind(plan.4)
    .bind(base_minor)
    .bind(discount_minor)
    .bind(gst_minor)
    .bind(total_minor)
    .bind(is_complimentary)
    .bind(payment_mode.as_deref())
    .bind(payment_ref.as_deref())
    .bind(&receipt_no)
    .bind(current.3)
    .bind(window.valid_until)
    .bind(notes_clean)
    .bind(admin.0.user_id)
    .execute(&mut **tx)
    .await?;

    let updated_license = fetch_outlet_license(tx, outlet_id).await?.into_summary(now);

    record_audit(
        tx,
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
            "payment_batch_id": batch_id,
            "discount_minor": discount_minor,
            "is_complimentary": is_complimentary,
            "total_amount_minor": total_minor,
            "duration_days": window.duration_days,
            "new_valid_until": window.valid_until,
        }),
        ip,
    )
    .await?;

    Ok(serde_json::json!({
        "transaction_id": tx_id,
        "receipt_number": receipt_no,
        "duration_days_added": window.duration_days,
        "license": updated_license,
    }))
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
    if let Some(ref k) = idem_key
        && let Some((status, json)) = lookup_idempotency(&mut tx, k, &endpoint, &req_hash).await?
    {
        tx.commit().await?;
        return Ok((StatusCode::from_u16(status as u16).unwrap_or(StatusCode::OK), Json(json)));
    }

    let body = apply_plan_tx(&mut tx, admin, ip.as_deref(), outlet_id, action, req, now).await?;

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
        "UPDATE outlet_licenses SET status = 'ACTIVE', starts_at = COALESCE(starts_at, $2), valid_until = $3, grace_until = $4, license_version = $5, suspended_reason = NULL, updated_by_user_id = $6 WHERE id = $1",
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
          (id, tenant_id, outlet_id, outlet_license_id, plan_id, action, duration_days, prev_valid_until, new_valid_until, notes, performed_by_user_id)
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
    if !admin.0.role.is_super_admin() {
        return Err(AppError::forbidden(
            "SUPER_ADMIN_REQUIRED",
            "Only Super Admin can suspend an outlet license.",
        ));
    }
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
        "UPDATE outlet_licenses SET status = 'SUSPENDED', suspended_reason = $2, license_version = $3, updated_by_user_id = $4 WHERE id = $1",
    )
    .bind(current.0)
    .bind(req.reason.trim())
    .bind(current.4 + 1)
    .bind(admin.0.user_id)
    .execute(&mut *tx)
    .await?;

    // Reject any unconsumed approved pairing requests so suspended outlets cannot finish pairing
    sqlx::query(
        "UPDATE pairing_requests SET status = 'REJECTED', rejected_reason = 'Outlet license suspended' WHERE approved_outlet_id = $1 AND status = 'APPROVED'",
    )
    .bind(outlet_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "INSERT INTO license_transactions (id, tenant_id, outlet_id, outlet_license_id, plan_id, action, prev_valid_until, new_valid_until, notes, performed_by_user_id) VALUES ($1, $2, $3, $4, $5, 'SUSPEND', $6, $6, $7, $8)",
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
        "UPDATE outlet_licenses SET status = $2::license_status, suspended_reason = NULL, license_version = $3, updated_by_user_id = $4 WHERE id = $1",
    )
    .bind(current.0)
    .bind(next_status)
    .bind(current.4 + 1)
    .bind(admin.0.user_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "INSERT INTO license_transactions (id, tenant_id, outlet_id, outlet_license_id, plan_id, action, prev_valid_until, new_valid_until, performed_by_user_id) VALUES ($1, $2, $3, $4, $5, 'REACTIVATE', $6, $6, $7)",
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

pub async fn bulk_license(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Json(req): Json<BulkLicenseRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if !admin.0.role.is_super_admin() {
        return Err(AppError::forbidden(
            "SUPER_ADMIN_REQUIRED",
            "Only Super Admin can run bulk license activations/renewals.",
        ));
    }
    let unique_outlet_ids = dedup_preserve_order(&req.outlet_ids);
    if unique_outlet_ids.is_empty() || unique_outlet_ids.len() > 50 {
        return Err(AppError::bad_request(
            "INVALID_BULK_COUNT",
            "Select between 1 and 50 unique outlets for bulk activation/renewal.",
        ));
    }
    let now = Utc::now();
    let ip = extract_client_ip(&headers);
    let is_complimentary = req.is_complimentary.unwrap_or(false);
    let allowed_modes = state.rules.read().await.allowed_payment_modes();
    let payment_mode = normalize_payment_mode(req.payment_mode.as_deref(), is_complimentary, &allowed_modes)?;
    let shared_ref = req
        .payment_reference
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_uppercase());
    let notes_clean = req.notes.as_deref().map(str::trim).filter(|s| !s.is_empty());

    let mut tx = begin_admin_tx(&state.db).await?;
    let plan: (Uuid, String, i64, i32, i32, i16) = sqlx::query_as(
        "SELECT id, name, price_minor, gst_rate_bps, duration_days, grace_days FROM license_plans WHERE code = $1 AND is_active = TRUE",
    )
    .bind(req.plan_code.trim().to_ascii_uppercase())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::bad_request("INVALID_PLAN", "Selected plan not found or inactive"))?;

    if let Some(ref pref) = shared_ref {
        let dup: Option<(Uuid,)> = sqlx::query_as(
            "SELECT id FROM payment_batches WHERE upper(payment_reference) = $1 AND is_voided = FALSE",
        )
        .bind(pref)
        .fetch_optional(&mut *tx)
        .await?;
        if dup.is_some() {
            return Err(AppError::conflict(
                "DUPLICATE_PAYMENT_REFERENCE",
                format!("Payment reference '{pref}' is already recorded on an active payment batch."),
            ));
        }
    }

    let (base_minor, gst_minor, _) = compute_plan_amount(plan.2, plan.3);
    let discount_minor = if is_complimentary {
        base_minor
    } else {
        req.discount_per_outlet_minor.unwrap_or(0).clamp(0, base_minor)
    };
    let total_minor = (base_minor - discount_minor + gst_minor).max(0);
    let batch_total_minor = total_minor * (unique_outlet_ids.len() as i64);

    // One clean payment_batches row owns the shared UTR — zero REF-1 / REF-2 mangling!
    let batch_id = new_id();
    sqlx::query(
        r#"
        INSERT INTO payment_batches (id, tenant_id, payment_mode, payment_reference, total_amount_minor, outlet_count, notes, performed_by_user_id)
        VALUES ($1, NULL, $2, $3, $4, $5, $6, $7)
        "#,
    )
    .bind(batch_id)
    .bind(payment_mode.as_deref())
    .bind(shared_ref.as_deref())
    .bind(batch_total_minor)
    .bind(unique_outlet_ids.len() as i32)
    .bind(notes_clean)
    .bind(admin.0.user_id)
    .execute(&mut *tx)
    .await?;

    let mut processed = Vec::with_capacity(unique_outlet_ids.len());

    for outlet_id in unique_outlet_ids.iter().copied() {
        let current = sqlx::query_as::<_, LicenseLockRow>(
            "SELECT id, tenant_id, status::text AS status, valid_until, grace_until, license_version FROM outlet_licenses WHERE outlet_id = $1 FOR UPDATE",
        )
        .bind(outlet_id)
        .fetch_one(&mut *tx)
        .await?;
        let current = (current.id, current.tenant_id, current.status, current.valid_until, current.grace_until, current.license_version);

        let stored_status = parse_license_status(&current.2);
        let effective = derive_effective_status(stored_status, current.3, current.4, now);
        let action = if current.3.is_none() { "ACTIVATE" } else { "RENEW" };
        let window = compute_license_window(
            now,
            current.3,
            Some(effective),
            plan.4 as i64,
            plan.5 as i64,
        );
        let receipt_no = next_receipt_number(&mut tx, now).await?;

        sqlx::query(
            "UPDATE outlet_licenses SET plan_id = $2, status = 'ACTIVE', starts_at = $3, valid_until = $4, grace_until = $5, license_version = $6, suspended_reason = NULL, updated_by_user_id = $7 WHERE id = $1",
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
              (id, tenant_id, outlet_id, outlet_license_id, payment_batch_id, plan_id, action, duration_days,
               base_amount_minor, discount_minor, gst_amount_minor, total_amount_minor, is_complimentary,
               payment_mode, payment_reference, receipt_number, prev_valid_until, new_valid_until, notes, performed_by_user_id)
            VALUES
              ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
            "#,
        )
        .bind(tx_id)
        .bind(current.1)
        .bind(outlet_id)
        .bind(current.0)
        .bind(batch_id)
        .bind(plan.0)
        .bind(action)
        .bind(plan.4)
        .bind(base_minor)
        .bind(discount_minor)
        .bind(gst_minor)
        .bind(total_minor)
        .bind(is_complimentary)
        .bind(payment_mode.as_deref())
        .bind(shared_ref.as_deref())
        .bind(&receipt_no)
        .bind(current.3)
        .bind(window.valid_until)
        .bind(notes_clean)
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
            serde_json::json!({ "plan_code": req.plan_code, "payment_batch_id": batch_id, "receipt_number": receipt_no, "total_amount_minor": total_minor }),
            ip.as_deref(),
        )
        .await?;
        processed.push(serde_json::json!({ "outlet_id": outlet_id, "receipt_number": receipt_no, "valid_until": window.valid_until }));
    }

    tx.commit().await?;
    for oid in &unique_outlet_ids {
        state.notify_outlet(*oid, "LICENSE_UPDATED");
    }
    Ok(Json(serde_json::json!({ "count": processed.len(), "payment_batch_id": batch_id, "total_amount_minor": batch_total_minor, "results": processed })))
}

pub async fn void_license_transaction(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Path(tx_id): Path<Uuid>,
    Json(req): Json<VoidTransactionRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if !admin.0.role.is_super_admin() {
        return Err(AppError::forbidden(
            "SUPER_ADMIN_REQUIRED",
            "Only Super Admin can void a license transaction.",
        ));
    }
    if req.reason.trim().len() < 3 {
        return Err(AppError::bad_request("REASON_REQUIRED", "A clear void reason is required."));
    }
    let now = Utc::now();
    let mut tx = begin_admin_tx(&state.db).await?;

    #[derive(sqlx::FromRow)]
    struct VoidTxRow {
        tenant_id: Uuid,
        outlet_id: Uuid,
        outlet_license_id: Uuid,
        payment_batch_id: Option<Uuid>,
        plan_id: Option<Uuid>,
        action: String,
        is_voided: bool,
        prev_valid_until: Option<DateTime<Utc>>,
        new_valid_until: Option<DateTime<Utc>>,
    }
    let orig = sqlx::query_as::<_, VoidTxRow>(
        r#"
        SELECT tenant_id, outlet_id, outlet_license_id, payment_batch_id, plan_id, action, is_voided, prev_valid_until, new_valid_until
        FROM license_transactions
        WHERE id = $1
        FOR UPDATE
        "#,
    )
    .bind(tx_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("TX_NOT_FOUND", "License transaction not found"))?;
    let orig = (orig.tenant_id, orig.outlet_id, orig.outlet_license_id, orig.payment_batch_id, orig.plan_id, orig.action, orig.is_voided, orig.prev_valid_until, orig.new_valid_until);

    if orig.6 {
        return Err(AppError::conflict("ALREADY_VOIDED", "This transaction has already been voided."));
    }
    if !matches!(orig.5.as_str(), "ACTIVATE" | "RENEW" | "EXTEND_DAYS") {
        return Err(AppError::bad_request("CANNOT_VOID", "Only ACTIVATE, RENEW, or EXTEND_DAYS transactions can be voided."));
    }

    // Lock the outlet license row before checking latest tx ordering.
    let lic: (i64, String, Option<Uuid>) = sqlx::query_as(
        "SELECT license_version, status::text, plan_id FROM outlet_licenses WHERE id = $1 FOR UPDATE",
    )
    .bind(orig.2)
    .fetch_one(&mut *tx)
    .await?;

    // Only allow voiding the MOST RECENT unvoided term-changing transaction so newer renewals cannot be wiped out.
    let latest_id: Option<Uuid> = sqlx::query_scalar(
        r#"
        SELECT id FROM license_transactions
        WHERE outlet_id = $1 AND is_voided = FALSE AND action IN ('ACTIVATE', 'RENEW', 'EXTEND_DAYS')
        ORDER BY created_at DESC, id DESC
        LIMIT 1
        "#,
    )
    .bind(orig.1)
    .fetch_optional(&mut *tx)
    .await?;
    if latest_id != Some(tx_id) {
        return Err(AppError::conflict(
            "NOT_LATEST_TRANSACTION",
            "Only the most recent active renewal/activation for this outlet can be voided. Void newer transactions first.",
        ));
    }

    sqlx::query("UPDATE license_transactions SET is_voided = TRUE, voided_at = now(), voided_by_user_id = $2, void_reason = $3 WHERE id = $1")
        .bind(tx_id)
        .bind(admin.0.user_id)
        .bind(req.reason.trim())
        .execute(&mut *tx)
        .await?;

    // If all sibling transactions in the same payment_batch are now voided, mark the batch voided so its UTR can be reused cleanly.
    if let Some(batch_id) = orig.3 {
        let remaining_active: i64 = sqlx::query_scalar(
            "SELECT COUNT(*)::bigint FROM license_transactions WHERE payment_batch_id = $1 AND is_voided = FALSE",
        )
        .bind(batch_id)
        .fetch_one(&mut *tx)
        .await?;
        if remaining_active == 0 {
            sqlx::query("UPDATE payment_batches SET is_voided = TRUE WHERE id = $1")
                .bind(batch_id)
                .execute(&mut *tx)
                .await?;
        }
    }

    let plan_grace_days: i64 = match orig.4.or(lic.2) {
        Some(pid) => sqlx::query_scalar::<_, i16>("SELECT grace_days FROM license_plans WHERE id = $1")
            .bind(pid)
            .fetch_optional(&mut *tx)
            .await?
            .map(i64::from)
            .unwrap_or(7),
        None => 7,
    };

    // Preserve SUSPENDED status if the outlet is currently suspended.
    let restored_status = if lic.1 == "SUSPENDED" {
        "SUSPENDED"
    } else {
        match orig.7 {
            Some(v) if v > now => "ACTIVE",
            Some(_) => "EXPIRED",
            None => "PENDING_ACTIVATION",
        }
    };
    let restored_grace = orig.7.map(|v| v + Duration::days(plan_grace_days));

    sqlx::query(
        "UPDATE outlet_licenses SET status = $2::license_status, valid_until = $3, grace_until = $4, license_version = $5, updated_by_user_id = $6 WHERE id = $1",
    )
    .bind(orig.2)
    .bind(restored_status)
    .bind(orig.7)
    .bind(restored_grace)
    .bind(lic.0 + 1)
    .bind(admin.0.user_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO license_transactions
          (id, tenant_id, outlet_id, outlet_license_id, plan_id, action, prev_valid_until, new_valid_until, notes, performed_by_user_id, reverses_transaction_id)
        VALUES
          ($1, $2, $3, $4, $5, 'VOID', $6, $7, $8, $9, $10)
        "#,
    )
    .bind(new_id())
    .bind(orig.0)
    .bind(orig.1)
    .bind(orig.2)
    .bind(orig.4)
    .bind(orig.8)
    .bind(orig.7)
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
        serde_json::json!({ "reason": req.reason.trim(), "restored_valid_until": orig.7, "restored_status": restored_status }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(orig.1, "LICENSE_UPDATED");

    Ok(Json(serde_json::json!({ "license": updated })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dedup_preserve_order_removes_duplicate_outlets() {
        let a = new_id();
        let b = new_id();
        let c = new_id();
        let out = dedup_preserve_order(&[a, b, a, c, b]);
        assert_eq!(out, vec![a, b, c]);
    }
}
