use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use uuid::Uuid;

use crate::auth::{extract_client_ip, AuthUser, TenantUser};
use crate::db::{begin_admin_tx, begin_tenant_tx, record_audit};
use crate::domain::new_id;
use crate::error::{AppError, AppResult};
use crate::services::licensing::fetch_outlet_license;
use crate::state::AppState;

#[derive(Debug, Serialize, FromRow)]
pub struct LicenseTransactionDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub plan_code: Option<String>,
    pub plan_name: Option<String>,
    pub action: String,
    pub paid_months: i16,
    pub bonus_months: i16,
    pub extra_days: i32,
    pub base_amount_minor: i64,
    pub discount_minor: i64,
    pub gst_amount_minor: i64,
    pub total_amount_minor: i64,
    pub is_comp: bool,
    pub payment_mode: Option<String>,
    pub payment_reference: Option<String>,
    pub receipt_number: Option<String>,
    pub prev_valid_until: Option<DateTime<Utc>>,
    pub new_valid_until: Option<DateTime<Utc>>,
    pub notes: Option<String>,
    pub is_voided: bool,
    pub void_reason: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CreatePaymentRequest {
    pub plan_code: String,
    pub payment_mode: String,
    pub payment_reference: String,
    pub notes: Option<String>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct PaymentRequestDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub outlet_name: String,
    pub tenant_name: String,
    pub plan_code: String,
    pub plan_name: String,
    pub payment_mode: String,
    pub payment_reference: String,
    pub amount_minor: i64,
    pub notes: Option<String>,
    pub status: String,
    pub rejection_reason: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct ReceiptDto {
    pub id: Uuid,
    pub receipt_number: String,
    pub action: String,
    pub trade_name: String,
    pub legal_name: String,
    pub outlet_code: String,
    pub gstin: Option<String>,
    pub address_line1: String,
    pub city: String,
    pub state_name: String,
    pub pincode: String,
    pub phone: String,
    pub plan_name: Option<String>,
    pub paid_months: i16,
    pub bonus_months: i16,
    pub base_amount_minor: i64,
    pub discount_minor: i64,
    pub gst_amount_minor: i64,
    pub total_amount_minor: i64,
    pub is_comp: bool,
    pub is_voided: bool,
    pub void_reason: Option<String>,
    pub payment_mode: Option<String>,
    pub payment_reference: Option<String>,
    pub prev_valid_until: Option<DateTime<Utc>>,
    pub new_valid_until: Option<DateTime<Utc>>,
    pub notes: Option<String>,
    pub created_at: DateTime<Utc>,
}

pub async fn get_outlet_license(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let summary = fetch_outlet_license(&mut tx, outlet_id).await?.into_summary(Utc::now());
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
    tx.commit().await?;

    Ok(Json(serde_json::json!({ "license": summary, "history": history })))
}

pub async fn create_payment_request(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<CreatePaymentRequest>,
) -> AppResult<(StatusCode, Json<PaymentRequestDto>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can submit payment requests"));
    }
    let payment_ref = req.payment_reference.trim().to_ascii_uppercase();
    if payment_ref.len() < 4 || payment_ref.len() > 80 {
        return Err(AppError::bad_request(
            "INVALID_PAYMENT_REF",
            "Enter a valid UTR / transaction reference (4–80 characters).",
        ));
    }
    let payment_mode = req.payment_mode.trim().to_ascii_uppercase();
    if !matches!(payment_mode.as_str(), "UPI" | "NEFT" | "IMPS" | "CARD" | "CASH") {
        return Err(AppError::bad_request("INVALID_PAYMENT_MODE", "Choose a valid payment mode."));
    }

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let outlet: (String, String) = sqlx::query_as(
        "SELECT o.trade_name, t.display_name FROM outlets o JOIN tenants t ON t.id = o.tenant_id WHERE o.id = $1",
    )
    .bind(outlet_id)
    .fetch_one(&mut *tx)
    .await?;

    let plan: (Uuid, String, String, i64) = sqlx::query_as(
        "SELECT id, code, name, price_minor FROM license_plans WHERE code = $1 AND is_active = TRUE",
    )
    .bind(req.plan_code.trim().to_ascii_uppercase())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::bad_request("INVALID_PLAN", "Selected plan not found or inactive"))?;

    // Global duplicate UTR check (outside tenant RLS) across both pending requests & active payment batches.
    {
        let mut admin_tx = begin_admin_tx(&state.db).await?;
        let dup_pending: Option<(Uuid,)> = sqlx::query_as(
            "SELECT id FROM license_payment_requests WHERE upper(payment_reference) = $1 AND status = 'PENDING'",
        )
        .bind(&payment_ref)
        .fetch_optional(&mut *admin_tx)
        .await?;
        if dup_pending.is_some() {
            return Err(AppError::conflict(
                "DUPLICATE_PAYMENT_REFERENCE",
                "This UTR / payment reference is already pending verification.",
            ));
        }
        let dup_batch: Option<(Uuid,)> = sqlx::query_as(
            "SELECT id FROM payment_batches WHERE upper(payment_reference) = $1 AND is_voided = FALSE",
        )
        .bind(&payment_ref)
        .fetch_optional(&mut *admin_tx)
        .await?;
        if dup_batch.is_some() {
            return Err(AppError::conflict(
                "DUPLICATE_PAYMENT_REFERENCE",
                "This UTR / payment reference has already been used for an active payment.",
            ));
        }
        admin_tx.commit().await?;
    }

    let id = new_id();
    let notes = req.notes.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let created_at: DateTime<Utc> = sqlx::query_scalar(
        r#"
        INSERT INTO license_payment_requests
          (id, tenant_id, outlet_id, plan_id, requested_by, payment_mode, payment_reference, amount_minor, notes)
        VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING created_at
        "#,
    )
    .bind(id)
    .bind(user.tenant_id)
    .bind(outlet_id)
    .bind(plan.0)
    .bind(user.user_id)
    .bind(&payment_mode)
    .bind(&payment_ref)
    .bind(plan.3)
    .bind(notes)
    .fetch_one(&mut *tx)
    .await?;

    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(outlet_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        "PAYMENT_REQUEST_CREATE",
        "license_payment_request",
        Some(id),
        serde_json::json!({ "plan_code": plan.1, "payment_ref": payment_ref, "amount_minor": plan.3 }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;

    Ok((
        StatusCode::CREATED,
        Json(PaymentRequestDto {
            id,
            outlet_id,
            outlet_name: outlet.0,
            tenant_name: outlet.1,
            plan_code: plan.1,
            plan_name: plan.2,
            payment_mode,
            payment_reference: payment_ref,
            amount_minor: plan.3,
            notes: notes.map(str::to_string),
            status: "PENDING".to_string(),
            rejection_reason: None,
            created_at,
        }),
    ))
}

pub async fn list_payment_requests(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<PaymentRequestDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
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
        WHERE pr.outlet_id = $1
        ORDER BY pr.created_at DESC
        LIMIT 30
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn get_receipt(
    State(state): State<AppState>,
    user: AuthUser,
    Path(tx_id): Path<Uuid>,
) -> AppResult<Json<ReceiptDto>> {
    let mut tx = if user.role.is_platform_admin() {
        begin_admin_tx(&state.db).await?
    } else {
        let tid = user
            .tenant_id
            .ok_or_else(|| AppError::forbidden("FORBIDDEN", "Tenant context required"))?;
        begin_tenant_tx(&state.db, tid).await?
    };

    let row = sqlx::query_as::<_, ReceiptDto>(
        r#"
        SELECT
          lt.id,
          COALESCE(lt.receipt_number, 'UNNUMBERED') AS receipt_number,
          lt.action,
          o.trade_name,
          o.legal_name,
          o.outlet_code,
          o.gstin::text,
          o.address_line1,
          o.city,
          o.state_name,
          o.pincode::text,
          o.phone,
          lp.name AS plan_name,
          lt.paid_months,
          lt.bonus_months,
          lt.base_amount_minor,
          lt.discount_minor,
          lt.gst_amount_minor,
          lt.total_amount_minor,
          lt.is_comp,
          lt.is_voided,
          lt.void_reason,
          lt.payment_mode,
          lt.payment_reference,
          lt.prev_valid_until,
          lt.new_valid_until,
          lt.notes,
          lt.created_at
        FROM license_transactions lt
        JOIN outlets o ON o.id = lt.outlet_id
        LEFT JOIN license_plans lp ON lp.id = lt.plan_id
        WHERE lt.id = $1
        "#,
    )
    .bind(tx_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("RECEIPT_NOT_FOUND", "Receipt not found"))?;
    tx.commit().await?;
    Ok(Json(row))
}
