use axum::extract::{Path, State};
use axum::Json;
use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::FromRow;
use uuid::Uuid;

use crate::auth::{AuthUser, TenantUser};
use crate::db::{begin_admin_tx, begin_tenant_tx};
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
    pub is_complimentary: bool,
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
    pub is_complimentary: bool,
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
    tx.commit().await?;

    Ok(Json(serde_json::json!({ "license": summary, "history": history })))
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
          lt.is_complimentary,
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
