use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::auth::{extract_client_ip, hash_password, StationAuth, TenantUser};
use crate::db::{begin_admin_tx, begin_tenant_tx, record_audit};
use crate::domain::new_id;
use crate::error::{AppError, AppResult};
use crate::routes::master_station::verify_station_pop;
pub use crate::services::outlet_defaults::ensure_outlet_defaults;
use crate::services::provisioning::ensure_outlets_keep_active_staff_tx;
use crate::state::AppState;

// =====================================================================
// DTOs
// =====================================================================

#[derive(Debug, Serialize, Deserialize, FromRow)]
pub struct OutletSettingsDto {
    pub outlet_id: Uuid,
    pub gst_registration_type: String,
    pub tax_pricing_mode: String,
    pub rounding_mode: String,
    pub discount_base: String,
    pub invoice_number_template: String,
    pub kot_prefix: String,
    pub kot_daily_reset: bool,
    pub session_ttl_hours: i16,
    pub kds_warning_minutes: i16,
    pub kds_overdue_minutes: i16,
    pub default_credit_term_days: i16,
    pub block_overdue_credit: bool,
    pub require_approval_for_cancel: bool,
    pub require_approval_for_reprint: bool,
    pub max_self_discount_bps: i32,
    pub upi_vpa: Option<String>,
    pub upi_payee_name: Option<String>,
    pub receipt_header: String,
    pub receipt_footer: String,
    pub print_upi_qr: bool,
    pub auto_print_kot: bool,
    pub auto_print_bill: bool,
    pub version: i64,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateOutletSettingsRequest {
    pub gst_registration_type: Option<String>,
    pub tax_pricing_mode: Option<String>,
    pub rounding_mode: Option<String>,
    pub discount_base: Option<String>,
    pub invoice_number_template: Option<String>,
    pub kot_prefix: Option<String>,
    pub kot_daily_reset: Option<bool>,
    pub session_ttl_hours: Option<i16>,
    pub kds_warning_minutes: Option<i16>,
    pub kds_overdue_minutes: Option<i16>,
    pub default_credit_term_days: Option<i16>,
    pub block_overdue_credit: Option<bool>,
    pub require_approval_for_cancel: Option<bool>,
    pub require_approval_for_reprint: Option<bool>,
    pub max_self_discount_bps: Option<i32>,
    pub upi_vpa: Option<String>,
    pub upi_payee_name: Option<String>,
    pub receipt_header: Option<String>,
    pub receipt_footer: Option<String>,
    pub print_upi_qr: Option<bool>,
    pub auto_print_kot: Option<bool>,
    pub auto_print_bill: Option<bool>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct TaxGroupDto {
    pub id: Uuid,
    pub name: String,
    pub tax_regime: String,
    pub components: serde_json::Value,
    pub is_inclusive: bool,
    pub is_default: bool,
    pub is_active: bool,
    pub version: i64,
}

#[derive(Debug, Deserialize)]
pub struct CreateTaxGroupRequest {
    pub name: String,
    pub tax_regime: String,
    pub components: serde_json::Value,
    pub is_inclusive: Option<bool>,
    pub is_default: Option<bool>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct OrderChannelDto {
    pub code: String,
    pub label: String,
    pub requires_table: bool,
    pub requires_address: bool,
    pub requires_phone: bool,
    pub is_active: bool,
    pub display_order: i16,
}

#[derive(Debug, Serialize, FromRow)]
pub struct PaymentMethodDto {
    pub code: String,
    pub name: String,
    pub is_credit_account: bool,
    pub requires_reference: bool,
    pub requires_customer: bool,
    pub is_active: bool,
    pub display_order: i16,
}

#[derive(Debug, Serialize, FromRow)]
pub struct KitchenStationDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub code: String,
    pub name: String,
    pub display_order: i16,
    pub is_active: bool,
    pub version: i64,
}

#[derive(Debug, Serialize, FromRow)]
pub struct SimpleReasonDto {
    pub id: Uuid,
    pub text: String,
    pub display_order: i16,
    pub is_active: bool,
}

#[derive(Debug, Serialize, FromRow)]
pub struct RoleDto {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    pub is_system: bool,
    pub is_super_role: bool,
    pub permissions: serde_json::Value,
    pub max_discount_bps: i32,
    pub max_void_minor: i64,
    pub version: i64,
}

#[derive(Debug, Serialize)]
pub struct StaffProfileDto {
    pub id: Uuid,
    pub username: String,
    pub full_name: String,
    pub phone: Option<String>,
    pub role_id: Uuid,
    pub role_name: String,
    pub outlet_ids: Vec<Uuid>,
    pub is_active: bool,
    pub version: i64,
}

#[derive(Debug, Deserialize)]
pub struct CreateStaffRequest {
    pub username: String,
    pub full_name: String,
    pub phone: Option<String>,
    pub role_id: Uuid,
    pub password: String,
    pub outlet_ids: Vec<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateStaffRequest {
    pub full_name: Option<String>,
    pub phone: Option<String>,
    pub role_id: Option<Uuid>,
    pub password: Option<String>,
    pub outlet_ids: Option<Vec<Uuid>>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Serialize)]
pub struct StaffSyncRecord {
    pub id: Uuid,
    pub username: String,
    pub full_name: String,
    pub role_id: Uuid,
    pub password_hash: String,
    pub permission_overrides: serde_json::Value,
    pub is_active: bool,
    pub version: i64,
}

#[derive(Debug, Deserialize)]
pub struct SyncPullQuery {
    pub settings_since: Option<i64>,
    pub staff_since: Option<i64>,
    pub catalog_since: Option<i64>,
    pub tables_since: Option<i64>,
    pub inventory_since: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct SyncCursorsDto {
    pub settings_version: i64,
    pub staff_version: i64,
    pub catalog_version: i64,
    pub tables_version: i64,
    pub inventory_version: i64,
}

async fn bump_outlet_cursor(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
    col: &str,
) -> AppResult<i64> {
    let sql = format!(
        "UPDATE outlet_sync_cursors SET {col} = {col} + 1 WHERE outlet_id = $1 RETURNING {col}"
    );
    let ver: i64 = sqlx::query_scalar(&sql)
        .bind(outlet_id)
        .fetch_one(&mut **tx)
        .await?;
    Ok(ver)
}

pub(crate) fn is_valid_upi_vpa(raw: &str) -> bool {
    let s = raw.trim();
    let Some((handle, psp)) = s.split_once('@') else {
        return false;
    };
    if psp.contains('@') || handle.len() < 2 || psp.len() < 2 {
        return false;
    }
    let handle_ok = handle
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'));
    let psp_ok = psp.bytes().all(|b| b.is_ascii_alphabetic());
    handle_ok && psp_ok
}

// =====================================================================
// Owner Web Routes
// =====================================================================

pub async fn get_outlet_settings(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<OutletSettingsDto>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    ensure_outlet_defaults(&mut tx, user.tenant_id, outlet_id).await?;
    let row = sqlx::query_as::<_, OutletSettingsDto>(
        r#"
        SELECT
          outlet_id, gst_registration_type, tax_pricing_mode, rounding_mode, discount_base,
          invoice_number_template, kot_prefix, kot_daily_reset, session_ttl_hours,
          kds_warning_minutes, kds_overdue_minutes, default_credit_term_days, block_overdue_credit,
          require_approval_for_cancel, require_approval_for_reprint,
          max_self_discount_bps, upi_vpa, upi_payee_name, receipt_header, receipt_footer,
          print_upi_qr, auto_print_kot, auto_print_bill, version, updated_at
        FROM outlet_settings
        WHERE outlet_id = $1
        "#,
    )
    .bind(outlet_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(row))
}

pub async fn update_outlet_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<UpdateOutletSettingsRequest>,
) -> AppResult<Json<OutletSettingsDto>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can update billing settings."));
    }
    if let Some(ref tpl) = req.invoice_number_template {
        let t = tpl.trim();
        if t.len() < 4 || t.len() > 24 {
            return Err(AppError::bad_request("INVALID_TEMPLATE", "Invoice number template must be 4–24 characters."));
        }
    }
    let normalized_upi_vpa: Option<Option<String>> = match req.upi_vpa.as_deref() {
        None => None,
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                Some(None)
            } else if is_valid_upi_vpa(trimmed) {
                Some(Some(trimmed.to_string()))
            } else {
                return Err(AppError::bad_request(
                    "INVALID_UPI_VPA",
                    "Enter a valid UPI ID (e.g. restaurant@okhdfcbank).",
                ));
            }
        }
    };
    let normalized_payee: Option<Option<String>> = req.upi_payee_name.as_deref().map(|raw| {
        let t = raw.trim();
        if t.is_empty() { None } else { Some(t.to_string()) }
    });
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    ensure_outlet_defaults(&mut tx, user.tenant_id, outlet_id).await?;
    let next_ver = bump_outlet_cursor(&mut tx, outlet_id, "settings_version").await?;

    let row = sqlx::query_as::<_, OutletSettingsDto>(
        r#"
        UPDATE outlet_settings SET
          gst_registration_type        = COALESCE($2, gst_registration_type),
          tax_pricing_mode             = COALESCE($3, tax_pricing_mode),
          rounding_mode                = COALESCE($4, rounding_mode),
          discount_base                = COALESCE($5, discount_base),
          invoice_number_template      = COALESCE($6, invoice_number_template),
          kot_prefix                   = COALESCE($7, kot_prefix),
          kot_daily_reset              = COALESCE($8, kot_daily_reset),
          session_ttl_hours            = COALESCE($9, session_ttl_hours),
          kds_warning_minutes          = COALESCE($10, kds_warning_minutes),
          kds_overdue_minutes          = COALESCE($11, kds_overdue_minutes),
          default_credit_term_days     = COALESCE($12, default_credit_term_days),
          block_overdue_credit         = COALESCE($13, block_overdue_credit),
          require_approval_for_cancel  = COALESCE($14, require_approval_for_cancel),
          require_approval_for_reprint = COALESCE($15, require_approval_for_reprint),
          max_self_discount_bps        = COALESCE($16, max_self_discount_bps),
          upi_vpa                      = CASE WHEN $18 THEN $19 ELSE upi_vpa END,
          upi_payee_name               = CASE WHEN $20 THEN $21 ELSE upi_payee_name END,
          receipt_header               = COALESCE($22, receipt_header),
          receipt_footer               = COALESCE($23, receipt_footer),
          print_upi_qr                 = COALESCE($24, print_upi_qr),
          auto_print_kot               = COALESCE($25, auto_print_kot),
          auto_print_bill              = COALESCE($26, auto_print_bill),
          version                      = $17
        WHERE outlet_id = $1
        RETURNING
          outlet_id, gst_registration_type, tax_pricing_mode, rounding_mode, discount_base,
          invoice_number_template, kot_prefix, kot_daily_reset, session_ttl_hours,
          kds_warning_minutes, kds_overdue_minutes, default_credit_term_days, block_overdue_credit,
          require_approval_for_cancel, require_approval_for_reprint,
          max_self_discount_bps, upi_vpa, upi_payee_name, receipt_header, receipt_footer,
          print_upi_qr, auto_print_kot, auto_print_bill, version, updated_at
        "#,
    )
    .bind(outlet_id)
    .bind(req.gst_registration_type.as_deref().map(|s| s.trim().to_ascii_uppercase()))
    .bind(req.tax_pricing_mode.as_deref().map(|s| s.trim().to_ascii_uppercase()))
    .bind(req.rounding_mode.as_deref().map(|s| s.trim().to_ascii_uppercase()))
    .bind(req.discount_base.as_deref().map(|s| s.trim().to_ascii_uppercase()))
    .bind(req.invoice_number_template.as_deref().map(str::trim))
    .bind(req.kot_prefix.as_deref().map(str::trim))
    .bind(req.kot_daily_reset)
    .bind(req.session_ttl_hours)
    .bind(req.kds_warning_minutes)
    .bind(req.kds_overdue_minutes)
    .bind(req.default_credit_term_days)
    .bind(req.block_overdue_credit)
    .bind(req.require_approval_for_cancel)
    .bind(req.require_approval_for_reprint)
    .bind(req.max_self_discount_bps)
    .bind(next_ver)
    .bind(normalized_upi_vpa.is_some())
    .bind(normalized_upi_vpa.flatten())
    .bind(normalized_payee.is_some())
    .bind(normalized_payee.flatten())
    .bind(req.receipt_header.as_deref().map(str::trim))
    .bind(req.receipt_footer.as_deref().map(str::trim))
    .bind(req.print_upi_qr)
    .bind(req.auto_print_kot)
    .bind(req.auto_print_bill)
    .fetch_one(&mut *tx)
    .await?;

    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(outlet_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        "OUTLET_SETTINGS_UPDATE",
        "outlet_settings",
        Some(outlet_id),
        serde_json::json!({ "version": next_ver, "gst_registration_type": row.gst_registration_type }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "SETTINGS_UPDATED");
    Ok(Json(row))
}

pub async fn list_roles(
    State(state): State<AppState>,
    user: TenantUser,
) -> AppResult<Json<Vec<RoleDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    if let Some((first_outlet,)) =
        sqlx::query_as::<_, (Uuid,)>("SELECT id FROM outlets LIMIT 1")
            .fetch_optional(&mut *tx)
            .await?
    {
        ensure_outlet_defaults(&mut tx, user.tenant_id, first_outlet).await?;
    }
    let rows = sqlx::query_as::<_, RoleDto>(
        r#"
        SELECT
          id, name, description, is_system, is_super_role, permissions,
          max_discount_bps, max_void_minor, version
        FROM staff_roles
        ORDER BY is_super_role DESC, name ASC
        "#,
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn list_tax_groups(
    State(state): State<AppState>,
    user: TenantUser,
) -> AppResult<Json<Vec<TaxGroupDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows = sqlx::query_as::<_, TaxGroupDto>(
        "SELECT id, name, tax_regime, components, is_inclusive, is_default, is_active, version FROM tax_groups ORDER BY name ASC",
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn create_tax_group(
    State(state): State<AppState>,
    user: TenantUser,
    Json(req): Json<CreateTaxGroupRequest>,
) -> AppResult<(StatusCode, Json<TaxGroupDto>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let name = req.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("INVALID_NAME", "Tax group name is required"));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let id = new_id();
    let row = sqlx::query_as::<_, TaxGroupDto>(
        r#"
        INSERT INTO tax_groups (id, tenant_id, name, tax_regime, components, is_inclusive, is_default)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, name, tax_regime, components, is_inclusive, is_default, is_active, version
        "#,
    )
    .bind(id)
    .bind(user.tenant_id)
    .bind(name)
    .bind(req.tax_regime.trim().to_ascii_uppercase())
    .bind(req.components)
    .bind(req.is_inclusive.unwrap_or(false))
    .bind(req.is_default.unwrap_or(false))
    .fetch_one(&mut *tx)
    .await?;

    let outlets: Vec<(Uuid,)> = sqlx::query_as("SELECT id FROM outlets")
        .fetch_all(&mut *tx)
        .await?;
    for (oid,) in &outlets {
        let _ = bump_outlet_cursor(&mut tx, *oid, "settings_version").await;
    }
    tx.commit().await?;
    for (oid,) in outlets {
        state.notify_outlet(oid, "SETTINGS_UPDATED");
    }
    Ok((StatusCode::CREATED, Json(row)))
}

pub async fn list_outlet_staff(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<StaffProfileDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    type StaffListRow = (Uuid, String, String, Option<String>, Uuid, String, bool, i64, Vec<Uuid>);
    let rows: Vec<StaffListRow> = sqlx::query_as(
        r#"
        SELECT
          s.id, s.username::text, s.full_name, s.phone, s.role_id, r.name,
          s.is_active, s.version,
          COALESCE(ARRAY_AGG(DISTINCT all_a.outlet_id) FILTER (WHERE all_a.outlet_id IS NOT NULL), '{}')
        FROM staff_members s
        JOIN staff_roles r ON r.id = s.role_id
        JOIN staff_member_outlets target_a
          ON target_a.staff_member_id = s.id AND target_a.outlet_id = $1
        LEFT JOIN staff_member_outlets all_a
          ON all_a.staff_member_id = s.id
        GROUP BY s.id, s.username, s.full_name, s.phone, s.role_id, r.name, s.is_active, s.version
        ORDER BY s.full_name ASC
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;

    let out = rows
        .into_iter()
        .map(|r| StaffProfileDto {
            id: r.0,
            username: r.1,
            full_name: r.2,
            phone: r.3,
            role_id: r.4,
            role_name: r.5,
            outlet_ids: r.8,
            is_active: r.6,
            version: r.7,
        })
        .collect();
    tx.commit().await?;
    Ok(Json(out))
}

#[derive(Debug, Deserialize)]
pub struct ToggleCodeItem {
    pub code: String,
    pub is_enabled: bool,
}

#[derive(Debug, Deserialize)]
pub struct UpdateOutletTogglesRequest {
    pub items: Vec<ToggleCodeItem>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct OutletChannelConfigDto {
    pub code: String,
    pub label: String,
    pub requires_table: bool,
    pub requires_address: bool,
    pub requires_phone: bool,
    pub is_enabled: bool,
    pub display_order: i16,
}

#[derive(Debug, Serialize, FromRow)]
pub struct OutletPaymentMethodConfigDto {
    pub code: String,
    pub name: String,
    pub is_credit_account: bool,
    pub requires_reference: bool,
    pub requires_customer: bool,
    pub is_enabled: bool,
    pub display_order: i16,
}

pub async fn get_outlet_channels(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<OutletChannelConfigDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    ensure_outlet_defaults(&mut tx, user.tenant_id, outlet_id).await?;
    let rows = sqlx::query_as::<_, OutletChannelConfigDto>(
        r#"
        SELECT
          oc.code, oc.label, oc.requires_table, oc.requires_address, oc.requires_phone,
          COALESCE(ooc.is_enabled, oc.is_active) AS is_enabled,
          COALESCE(ooc.display_order, oc.display_order) AS display_order
        FROM order_channels oc
        LEFT JOIN outlet_order_channels ooc
          ON ooc.outlet_id = $1 AND upper(ooc.order_channel_code) = upper(oc.code)
        WHERE oc.tenant_id = $2
        ORDER BY COALESCE(ooc.display_order, oc.display_order) ASC, oc.code ASC
        "#,
    )
    .bind(outlet_id)
    .bind(user.tenant_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn update_outlet_channels(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<UpdateOutletTogglesRequest>,
) -> AppResult<Json<Vec<OutletChannelConfigDto>>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can update order channels."));
    }
    if !req.items.iter().any(|i| i.is_enabled) {
        return Err(AppError::bad_request("CHANNEL_REQUIRED", "Keep at least one order channel enabled."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    ensure_outlet_defaults(&mut tx, user.tenant_id, outlet_id).await?;
    for item in &req.items {
        let code = item.code.trim().to_ascii_uppercase();
        sqlx::query(
            r#"
            INSERT INTO outlet_order_channels (outlet_id, order_channel_code, tenant_id, is_enabled)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (outlet_id, order_channel_code) DO UPDATE SET is_enabled = EXCLUDED.is_enabled
            "#,
        )
        .bind(outlet_id)
        .bind(code)
        .bind(user.tenant_id)
        .bind(item.is_enabled)
        .execute(&mut *tx)
        .await?;
    }
    let _ = bump_outlet_cursor(&mut tx, outlet_id, "settings_version").await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "SETTINGS_UPDATED");
    get_outlet_channels(State(state), user, Path(outlet_id)).await
}

pub async fn get_outlet_payment_methods(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<OutletPaymentMethodConfigDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    ensure_outlet_defaults(&mut tx, user.tenant_id, outlet_id).await?;
    let rows = sqlx::query_as::<_, OutletPaymentMethodConfigDto>(
        r#"
        SELECT
          pm.code, pm.name, pm.is_credit_account, pm.requires_reference, pm.requires_customer,
          COALESCE(opm.is_enabled, pm.is_active) AS is_enabled,
          COALESCE(opm.display_order, pm.display_order) AS display_order
        FROM payment_methods pm
        LEFT JOIN outlet_payment_methods opm
          ON opm.outlet_id = $1 AND upper(opm.payment_method_code) = upper(pm.code)
        WHERE pm.tenant_id = $2
        ORDER BY COALESCE(opm.display_order, pm.display_order) ASC, pm.code ASC
        "#,
    )
    .bind(outlet_id)
    .bind(user.tenant_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn update_outlet_payment_methods(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<UpdateOutletTogglesRequest>,
) -> AppResult<Json<Vec<OutletPaymentMethodConfigDto>>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can update payment methods."));
    }
    if !req.items.iter().any(|i| i.is_enabled) {
        return Err(AppError::bad_request("PAYMENT_REQUIRED", "Keep at least one payment method enabled."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    ensure_outlet_defaults(&mut tx, user.tenant_id, outlet_id).await?;
    for item in &req.items {
        let code = item.code.trim().to_ascii_uppercase();
        sqlx::query(
            r#"
            INSERT INTO outlet_payment_methods (outlet_id, payment_method_code, tenant_id, is_enabled)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (outlet_id, payment_method_code) DO UPDATE SET is_enabled = EXCLUDED.is_enabled
            "#,
        )
        .bind(outlet_id)
        .bind(code)
        .bind(user.tenant_id)
        .bind(item.is_enabled)
        .execute(&mut *tx)
        .await?;
    }
    let _ = bump_outlet_cursor(&mut tx, outlet_id, "settings_version").await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "SETTINGS_UPDATED");
    get_outlet_payment_methods(State(state), user, Path(outlet_id)).await
}

pub async fn list_staff(
    State(state): State<AppState>,
    user: TenantUser,
) -> AppResult<Json<Vec<StaffProfileDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    type StaffListRow = (Uuid, String, String, Option<String>, Uuid, String, bool, i64, Vec<Uuid>);
    let rows: Vec<StaffListRow> = sqlx::query_as(
        r#"
        SELECT
          s.id, s.username::text, s.full_name, s.phone, s.role_id, r.name,
          s.is_active, s.version,
          COALESCE(ARRAY_AGG(a.outlet_id) FILTER (WHERE a.outlet_id IS NOT NULL), '{}')
        FROM staff_members s
        JOIN staff_roles r ON r.id = s.role_id
        LEFT JOIN staff_member_outlets a ON a.staff_member_id = s.id
        GROUP BY s.id, s.username, s.full_name, s.phone, s.role_id, r.name, s.is_active, s.version, s.created_at
        ORDER BY s.created_at ASC
        "#,
    )
    .fetch_all(&mut *tx)
    .await?;

    let out = rows
        .into_iter()
        .map(|r| StaffProfileDto {
            id: r.0,
            username: r.1,
            full_name: r.2,
            phone: r.3,
            role_id: r.4,
            role_name: r.5,
            outlet_ids: r.8,
            is_active: r.6,
            version: r.7,
        })
        .collect();
    tx.commit().await?;
    Ok(Json(out))
}

pub async fn create_staff(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Json(req): Json<CreateStaffRequest>,
) -> AppResult<(StatusCode, Json<StaffProfileDto>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can add staff."));
    }
    let username = req.username.trim().to_lowercase();
    let full_name = req.full_name.trim();
    if username.len() < 2 || full_name.len() < 2 {
        return Err(AppError::bad_request("INVALID_STAFF", "Username and full name are required."));
    }
    let pw = req.password.trim();
    if pw.len() < 6 {
        return Err(AppError::bad_request(
            "WEAK_PASSWORD",
            "Staff password must be at least 6 characters.",
        ));
    }
    let password_hash = hash_password(pw)?;

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let role_name: String = sqlx::query_scalar("SELECT name FROM staff_roles WHERE id = $1")
        .bind(req.role_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::bad_request("INVALID_ROLE", "Selected role not found"))?;

    let staff_id = new_id();
    let phone = req.phone.as_deref().map(str::trim).filter(|s| !s.is_empty());
    sqlx::query(
        r#"
        INSERT INTO staff_members (id, tenant_id, username, full_name, phone, role_id, password_hash)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        "#,
    )
    .bind(staff_id)
    .bind(user.tenant_id)
    .bind(&username)
    .bind(full_name)
    .bind(phone)
    .bind(req.role_id)
    .bind(&password_hash)
    .execute(&mut *tx)
    .await?;

    let mut assigned = Vec::new();
    for oid in req.outlet_ids.iter().copied() {
        ensure_outlet_defaults(&mut tx, user.tenant_id, oid).await?;
        sqlx::query(
            "INSERT INTO staff_member_outlets (staff_member_id, outlet_id, tenant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        )
        .bind(staff_id)
        .bind(oid)
        .bind(user.tenant_id)
        .execute(&mut *tx)
        .await?;
        let _ = bump_outlet_cursor(&mut tx, oid, "staff_version").await;
        assigned.push(oid);
    }

    record_audit(
        &mut tx,
        Some(user.tenant_id),
        assigned.first().copied(),
        Some(user.user_id),
        Some(user.role.as_str()),
        "STAFF_CREATE",
        "staff_profile",
        Some(staff_id),
        serde_json::json!({ "username": username, "role": role_name }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    for oid in &assigned {
        state.notify_outlet(*oid, "STAFF_UPDATED");
    }

    Ok((
        StatusCode::CREATED,
        Json(StaffProfileDto {
            id: staff_id,
            username,
            full_name: full_name.to_string(),
            phone: phone.map(str::to_string),
            role_id: req.role_id,
            role_name,
            outlet_ids: assigned,
            is_active: true,
            version: 1,
        }),
    ))
}

pub async fn update_staff(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(staff_id): Path<Uuid>,
    Json(req): Json<UpdateStaffRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can update staff."));
    }
    let password_hash = match req.password.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(pw) => {
            if pw.len() < 6 {
                return Err(AppError::bad_request("WEAK_PASSWORD", "Staff password must be at least 6 characters."));
            }
            Some(hash_password(pw)?)
        }
        None => None,
    };

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let prev_outlets: Vec<(Uuid,)> = sqlx::query_as(
        "SELECT outlet_id FROM staff_member_outlets WHERE staff_member_id = $1",
    )
    .bind(staff_id)
    .fetch_all(&mut *tx)
    .await?;
    let prev_outlet_ids: Vec<Uuid> = prev_outlets.iter().map(|x| x.0).collect();

    // Never allow disabling the last active staff account of any assigned outlet.
    if req.is_active == Some(false) {
        ensure_outlets_keep_active_staff_tx(&mut tx, &prev_outlet_ids, staff_id).await?;
    }
    // Never allow unassigning an outlet from its last active staff account.
    if let Some(ref oids) = req.outlet_ids {
        let removed: Vec<Uuid> = prev_outlet_ids
            .iter()
            .copied()
            .filter(|id| !oids.contains(id))
            .collect();
        if !removed.is_empty() {
            ensure_outlets_keep_active_staff_tx(&mut tx, &removed, staff_id).await?;
        }
    }

    let updated = sqlx::query(
        r#"
        UPDATE staff_members SET
          full_name     = COALESCE($2, full_name),
          phone         = COALESCE($3, phone),
          role_id       = COALESCE($4, role_id),
          password_hash = COALESCE($5, password_hash),
          is_active     = COALESCE($6, is_active),
          version       = version + 1
        WHERE id = $1
        "#,
    )
    .bind(staff_id)
    .bind(req.full_name.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.phone.as_deref().map(str::trim))
    .bind(req.role_id)
    .bind(password_hash.as_deref())
    .bind(req.is_active)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(AppError::not_found("STAFF_NOT_FOUND", "Staff profile not found"));
    }

    let mut notify_outlets: std::collections::HashSet<Uuid> =
        prev_outlets.into_iter().map(|x| x.0).collect();

    if let Some(ref oids) = req.outlet_ids {
        sqlx::query("DELETE FROM staff_member_outlets WHERE staff_member_id = $1")
            .bind(staff_id)
            .execute(&mut *tx)
            .await?;
        for oid in oids {
            ensure_outlet_defaults(&mut tx, user.tenant_id, *oid).await?;
            sqlx::query(
                "INSERT INTO staff_member_outlets (staff_member_id, outlet_id, tenant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
            )
            .bind(staff_id)
            .bind(*oid)
            .bind(user.tenant_id)
            .execute(&mut *tx)
            .await?;
            notify_outlets.insert(*oid);
        }
    }

    for oid in &notify_outlets {
        let _ = bump_outlet_cursor(&mut tx, *oid, "staff_version").await;
    }

    record_audit(
        &mut tx,
        Some(user.tenant_id),
        notify_outlets.iter().next().copied(),
        Some(user.user_id),
        Some(user.role.as_str()),
        "STAFF_UPDATE",
        "staff_profile",
        Some(staff_id),
        serde_json::json!({ "is_active": req.is_active }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    for oid in notify_outlets {
        state.notify_outlet(oid, "STAFF_UPDATED");
    }

    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn delete_staff(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(staff_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can delete staff."));
    }

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let exists: Option<(String,)> = sqlx::query_as("SELECT username::text FROM staff_members WHERE id = $1")
        .bind(staff_id)
        .fetch_optional(&mut *tx)
        .await?;
    let Some((username,)) = exists else {
        return Err(AppError::not_found("STAFF_NOT_FOUND", "Staff profile not found"));
    };

    let assigned: Vec<(Uuid,)> = sqlx::query_as(
        "SELECT outlet_id FROM staff_member_outlets WHERE staff_member_id = $1",
    )
    .bind(staff_id)
    .fetch_all(&mut *tx)
    .await?;
    let outlet_ids: Vec<Uuid> = assigned.into_iter().map(|x| x.0).collect();

    // Enforce hard minimum of 1 active staff account per outlet.
    ensure_outlets_keep_active_staff_tx(&mut tx, &outlet_ids, staff_id).await?;

    sqlx::query("DELETE FROM staff_members WHERE id = $1")
        .bind(staff_id)
        .execute(&mut *tx)
        .await?;

    for &oid in &outlet_ids {
        let _ = bump_outlet_cursor(&mut tx, oid, "staff_version").await;
    }

    record_audit(
        &mut tx,
        Some(user.tenant_id),
        outlet_ids.first().copied(),
        Some(user.user_id),
        Some(user.role.as_str()),
        "STAFF_DELETE",
        "staff_profile",
        Some(staff_id),
        serde_json::json!({ "username": username }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;

    for oid in outlet_ids {
        state.notify_outlet(oid, "STAFF_UPDATED");
    }

    Ok(StatusCode::NO_CONTENT)
}

// =====================================================================
// Device Delta Pull Endpoint (Cloud -> Master PC SQLite Mirror)
// =====================================================================

pub async fn device_sync_pull(
    State(state): State<AppState>,
    headers: HeaderMap,
    device: StationAuth,
    Query(q): Query<SyncPullQuery>,
) -> AppResult<Json<serde_json::Value>> {
    let now = Utc::now();
    let _client_proto = crate::protocol::check_protocol_compat(&headers)?;
    verify_station_pop(&headers, device.station_id, &device.pubkey_b64, now.timestamp())?;
    device.require_active()?;

    let settings_since = q.settings_since.unwrap_or(0);
    let staff_since = q.staff_since.unwrap_or(0);
    let catalog_since = q.catalog_since.unwrap_or(0);
    let tables_since = q.tables_since.unwrap_or(0);
    let inventory_since = q.inventory_since.unwrap_or(0);

    let mut tx = begin_admin_tx(&state.db).await?;
    ensure_outlet_defaults(&mut tx, device.tenant_id, device.outlet_id).await?;

    let cursors: (i64, i64, i64, i64, i64) = sqlx::query_as(
        "SELECT settings_version, staff_version, catalog_version, tables_version, inventory_version FROM outlet_sync_cursors WHERE outlet_id = $1",
    )
    .bind(device.outlet_id)
    .fetch_one(&mut *tx)
    .await?;

    let mut payload = serde_json::json!({
        "cursors": SyncCursorsDto {
            settings_version: cursors.0,
            staff_version: cursors.1,
            catalog_version: cursors.2,
            tables_version: cursors.3,
            inventory_version: cursors.4,
        },
        "protocol_version": crate::protocol::PROTOCOL_VERSION,
        "capabilities": crate::protocol::SERVER_CAPABILITIES,
        "server_time_utc": now,
    });

    if cursors.0 > settings_since {
        let settings = sqlx::query_as::<_, OutletSettingsDto>(
            r#"
            SELECT
              outlet_id, gst_registration_type, tax_pricing_mode, rounding_mode, discount_base,
              invoice_number_template, kot_prefix, kot_daily_reset, session_ttl_hours,
              kds_warning_minutes, kds_overdue_minutes, default_credit_term_days, block_overdue_credit,
              require_approval_for_cancel, require_approval_for_reprint,
              max_self_discount_bps, upi_vpa, upi_payee_name, receipt_header, receipt_footer,
              print_upi_qr, auto_print_kot, auto_print_bill, version, updated_at
            FROM outlet_settings
            WHERE outlet_id = $1
            "#,
        )
        .bind(device.outlet_id)
        .fetch_one(&mut *tx)
        .await?;

        let tax_groups = sqlx::query_as::<_, TaxGroupDto>(
            "SELECT id, name, tax_regime, components, is_inclusive, is_default, is_active, version FROM tax_groups WHERE tenant_id = $1",
        )
        .bind(device.tenant_id)
        .fetch_all(&mut *tx)
        .await?;

        let channels = sqlx::query_as::<_, OrderChannelDto>(
            r#"
            SELECT
              oc.code, oc.label, oc.requires_table, oc.requires_address, oc.requires_phone,
              COALESCE(ooc.is_enabled, oc.is_active) AS is_active,
              COALESCE(ooc.display_order, oc.display_order) AS display_order
            FROM order_channels oc
            LEFT JOIN outlet_order_channels ooc
              ON ooc.outlet_id = $2 AND upper(ooc.order_channel_code) = upper(oc.code)
            WHERE oc.tenant_id = $1
            ORDER BY COALESCE(ooc.display_order, oc.display_order)
            "#,
        )
        .bind(device.tenant_id)
        .bind(device.outlet_id)
        .fetch_all(&mut *tx)
        .await?;

        let payment_methods = sqlx::query_as::<_, PaymentMethodDto>(
            r#"
            SELECT
              pm.code, pm.name, pm.is_credit_account, pm.requires_reference, pm.requires_customer,
              COALESCE(opm.is_enabled, pm.is_active) AS is_active,
              COALESCE(opm.display_order, pm.display_order) AS display_order
            FROM payment_methods pm
            LEFT JOIN outlet_payment_methods opm
              ON opm.outlet_id = $2 AND upper(opm.payment_method_code) = upper(pm.code)
            WHERE pm.tenant_id = $1
            ORDER BY COALESCE(opm.display_order, pm.display_order)
            "#,
        )
        .bind(device.tenant_id)
        .bind(device.outlet_id)
        .fetch_all(&mut *tx)
        .await?;

        let stations = sqlx::query_as::<_, KitchenStationDto>(
            "SELECT id, outlet_id, code, name, display_order, is_active, version FROM kitchen_stations WHERE outlet_id = $1 ORDER BY display_order",
        )
        .bind(device.outlet_id)
        .fetch_all(&mut *tx)
        .await?;

        let cancellation_reasons = sqlx::query_as::<_, SimpleReasonDto>(
            "SELECT id, reason AS text, display_order, is_active FROM cancellation_reasons WHERE tenant_id = $1 ORDER BY display_order",
        )
        .bind(device.tenant_id)
        .fetch_all(&mut *tx)
        .await?;

        let cooking_instructions = sqlx::query_as::<_, SimpleReasonDto>(
            "SELECT id, label AS text, display_order, is_active FROM cooking_instruction_presets WHERE tenant_id = $1 AND (outlet_id IS NULL OR outlet_id = $2) ORDER BY display_order",
        )
        .bind(device.tenant_id)
        .bind(device.outlet_id)
        .fetch_all(&mut *tx)
        .await?;

        payload["settings_bundle"] = serde_json::json!({
            "outlet_settings": settings,
            "tax_groups": tax_groups,
            "order_channels": channels,
            "payment_methods": payment_methods,
            "kitchen_stations": stations,
            "cancellation_reasons": cancellation_reasons,
            "cooking_instructions": cooking_instructions,
        });
    }

    if cursors.1 > staff_since {
        let roles = sqlx::query_as::<_, RoleDto>(
            r#"
            SELECT
              id, name, description, is_system, is_super_role, permissions,
              max_discount_bps, max_void_minor, version
            FROM staff_roles
            WHERE tenant_id = $1
            "#,
        )
        .bind(device.tenant_id)
        .fetch_all(&mut *tx)
        .await?;

        type StaffSyncRow = (Uuid, String, String, Uuid, String, serde_json::Value, bool, i64);
        let staff_rows: Vec<StaffSyncRow> = sqlx::query_as(
                r#"
                SELECT
                  s.id, s.username::text, s.full_name, s.role_id, s.password_hash,
                  s.permission_overrides, s.is_active, s.version
                FROM staff_members s
                JOIN staff_member_outlets a ON a.staff_member_id = s.id
                WHERE a.outlet_id = $1
                "#,
            )
            .bind(device.outlet_id)
            .fetch_all(&mut *tx)
            .await?;

        let staff: Vec<StaffSyncRecord> = staff_rows
            .into_iter()
            .map(|r| StaffSyncRecord {
                id: r.0,
                username: r.1,
                full_name: r.2,
                role_id: r.3,
                password_hash: r.4,
                permission_overrides: r.5,
                is_active: r.6,
                version: r.7,
            })
            .collect();

        payload["staff_bundle"] = serde_json::json!({
            "roles": roles,
            "staff": staff,
        });
    }

    if cursors.2 > catalog_since {
        let catalog_bundle = crate::routes::catalog::load_catalog_bundle(&mut tx, device.tenant_id, device.outlet_id).await?;
        payload["catalog_bundle"] = serde_json::to_value(catalog_bundle)
            .map_err(|e| AppError::internal(format!("catalog serialize failed: {e}")))?;
    }

    if cursors.3 > tables_since {
        let tables_bundle = crate::routes::floorplan::load_tables_bundle(&mut tx, device.outlet_id).await?;
        payload["tables_bundle"] = serde_json::to_value(tables_bundle)
            .map_err(|e| AppError::internal(format!("tables serialize failed: {e}")))?;
    }

    if cursors.4 > inventory_since {
        let inventory_bundle = crate::routes::inventory::load_inventory_bundle(&mut tx, device.outlet_id).await?;
        payload["inventory_bundle"] = inventory_bundle;
    }

    tx.commit().await?;
    Ok(Json(payload))
}

pub async fn list_kitchen_stations(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<KitchenStationDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let stations = sqlx::query_as::<_, KitchenStationDto>(
        "SELECT id, outlet_id, code, name, display_order, is_active, version FROM kitchen_stations WHERE outlet_id = $1 ORDER BY display_order ASC, name ASC",
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(stations))
}
