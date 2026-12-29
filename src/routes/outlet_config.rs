use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::Json;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::auth::{extract_client_ip, StationAuth, TenantUser};
use crate::db::{begin_admin_tx, begin_tenant_tx, record_audit};
use crate::error::{AppError, AppResult};
use crate::routes::master_station::verify_station_pop;
use crate::routes::staff_rbac::load_staff_sync_bundle;
pub use crate::services::outlet_defaults::ensure_outlet_defaults;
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
    pub upi_vpa: Option<String>,
    pub upi_payee_name: Option<String>,
    pub receipt_header: String,
    pub receipt_footer: String,
    pub print_upi_qr: bool,
    pub auto_print_kot: bool,
    pub auto_print_bill: bool,
    pub custom_charges: serde_json::Value,
    pub inventory_mode: String,
    pub inventory_deduction_mode: String,
    pub auto_86_on_zero_stock: bool,
    pub price_alert_threshold_bps: i32,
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
    pub upi_vpa: Option<String>,
    pub upi_payee_name: Option<String>,
    pub receipt_header: Option<String>,
    pub receipt_footer: Option<String>,
    pub print_upi_qr: Option<bool>,
    pub auto_print_kot: Option<bool>,
    pub auto_print_bill: Option<bool>,
    pub custom_charges: Option<serde_json::Value>,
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

pub(crate) fn validate_custom_charges(raw: &serde_json::Value) -> AppResult<serde_json::Value> {
    let arr = raw.as_array().ok_or_else(|| {
        AppError::bad_request("INVALID_CUSTOM_CHARGES", "Charge templates must be a list.")
    })?;
    if arr.len() > 20 {
        return Err(AppError::bad_request(
            "TOO_MANY_CHARGES",
            "Maximum 20 charge templates are allowed per outlet.",
        ));
    }
    let mut out = Vec::with_capacity(arr.len());
    for entry in arr {
        let obj = entry.as_object().ok_or_else(|| {
            AppError::bad_request("INVALID_CUSTOM_CHARGES", "Each charge template must be an object.")
        })?;
        let label = obj
            .get("label")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if label.is_empty() || label.len() > 48 {
            return Err(AppError::bad_request(
                "INVALID_CHARGE_LABEL",
                "Each charge template label must be between 1 and 48 characters.",
            ));
        }
        let id = obj
            .get("id")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| crate::new_id().to_string());
        let rate_type = obj
            .get("rate_type")
            .and_then(|v| v.as_str())
            .unwrap_or("FLAT_MINOR")
            .trim()
            .to_ascii_uppercase();
        if !matches!(rate_type.as_str(), "PERCENT_BPS" | "FLAT_MINOR") {
            return Err(AppError::bad_request(
                "INVALID_CHARGE_RATE_TYPE",
                "Charge rate type must be PERCENT_BPS or FLAT_MINOR.",
            ));
        }
        let rate_value = obj.get("rate_value").and_then(|v| v.as_i64()).unwrap_or(-1);
        let max_val = if rate_type == "PERCENT_BPS" { 10_000 } else { 10_000_000 };
        if !(0..=max_val).contains(&rate_value) {
            return Err(AppError::bad_request(
                "INVALID_CHARGE_RATE",
                format!("Charge rate value for '{label}' is out of allowed range."),
            ));
        }
        let is_voluntary = obj.get("is_voluntary").and_then(|v| v.as_bool()).unwrap_or(false);
        let is_taxable = obj.get("is_taxable").and_then(|v| v.as_bool()).unwrap_or(false);
        let default_applied = obj.get("default_applied").and_then(|v| v.as_bool()).unwrap_or(false);
        if is_voluntary && default_applied {
            return Err(AppError::bad_request(
                "VOLUNTARY_CHARGE_AUTO_APPLY",
                format!("Optional charge '{label}' cannot be enabled by default."),
            ));
        }
        if is_voluntary && is_taxable {
            return Err(AppError::bad_request(
                "VOLUNTARY_CHARGE_TAXABLE",
                format!("Optional charge '{label}' cannot be marked taxable."),
            ));
        }
        let channels: Vec<String> = obj
            .get("channels")
            .and_then(|v| v.as_array())
            .map(|cs| {
                cs.iter()
                    .filter_map(|v| v.as_str())
                    .map(|s| s.trim().to_ascii_uppercase())
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        let section_ids: Vec<String> = obj
            .get("section_ids")
            .and_then(|v| v.as_array())
            .map(|ss| {
                ss.iter()
                    .filter_map(|v| v.as_str())
                    .filter_map(|s| Uuid::parse_str(s.trim()).ok())
                    .map(|u| u.to_string())
                    .collect()
            })
            .unwrap_or_default();
        let is_active = obj.get("is_active").and_then(|v| v.as_bool()).unwrap_or(true);
        out.push(serde_json::json!({
            "id": id,
            "label": label,
            "rate_type": rate_type,
            "rate_value": rate_value,
            "channels": channels,
            "section_ids": section_ids,
            "is_voluntary": is_voluntary,
            "is_taxable": is_taxable,
            "default_applied": default_applied,
            "is_active": is_active,
        }));
    }
    Ok(serde_json::Value::Array(out))
}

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
          upi_vpa, upi_payee_name, receipt_header, receipt_footer,
          print_upi_qr, auto_print_kot, auto_print_bill, custom_charges,
          inventory_mode, inventory_deduction_mode, auto_86_on_zero_stock, price_alert_threshold_bps,
          version, updated_at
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
    let rules_snap = state.rules.read().await.clone();
    if let Some(rm) = req.rounding_mode.as_deref()
        && !rules_snap.is_valid_rounding_mode(rm)
    {
        let allowed: Vec<String> = rules_snap.rounding_modes().into_iter().map(|m| m.code).collect();
        return Err(AppError::bad_request(
            "INVALID_ROUNDING_MODE",
            format!("Rounding mode must be one of: {}.", allowed.join(", ")),
        ));
    }
    let kds_lim = rules_snap.kds_limits();
    if let Some(w) = req.kds_warning_minutes
        && (w < kds_lim.warning_min || w > kds_lim.warning_max)
    {
        return Err(AppError::bad_request(
            "INVALID_KDS_WARNING",
            format!(
                "KDS warning minutes must be between {} and {}.",
                kds_lim.warning_min, kds_lim.warning_max
            ),
        ));
    }
    if let Some(o) = req.kds_overdue_minutes
        && (o < kds_lim.overdue_min || o > kds_lim.overdue_max)
    {
        return Err(AppError::bad_request(
            "INVALID_KDS_OVERDUE",
            format!(
                "KDS overdue minutes must be between {} and {}.",
                kds_lim.overdue_min, kds_lim.overdue_max
            ),
        ));
    }
    let validated_charges = match req.custom_charges.as_ref() {
        Some(raw) => Some(validate_custom_charges(raw)?),
        None => None,
    };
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
          upi_vpa                      = CASE WHEN $15 THEN $16 ELSE upi_vpa END,
          upi_payee_name               = CASE WHEN $17 THEN $18 ELSE upi_payee_name END,
          receipt_header               = COALESCE($19, receipt_header),
          receipt_footer               = COALESCE($20, receipt_footer),
          print_upi_qr                 = COALESCE($21, print_upi_qr),
          auto_print_kot               = COALESCE($22, auto_print_kot),
          auto_print_bill              = COALESCE($23, auto_print_bill),
          custom_charges               = COALESCE($24, custom_charges),
          version                      = $14
        WHERE outlet_id = $1
        RETURNING
          outlet_id, gst_registration_type, tax_pricing_mode, rounding_mode, discount_base,
          invoice_number_template, kot_prefix, kot_daily_reset, session_ttl_hours,
          kds_warning_minutes, kds_overdue_minutes, default_credit_term_days, block_overdue_credit,
          upi_vpa, upi_payee_name, receipt_header, receipt_footer,
          print_upi_qr, auto_print_kot, auto_print_bill, custom_charges,
          inventory_mode, inventory_deduction_mode, auto_86_on_zero_stock, price_alert_threshold_bps,
          version, updated_at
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
    .bind(validated_charges)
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
              upi_vpa, upi_payee_name, receipt_header, receipt_footer,
              print_upi_qr, auto_print_kot, auto_print_bill, custom_charges,
              inventory_mode, inventory_deduction_mode, auto_86_on_zero_stock, price_alert_threshold_bps,
              version, updated_at
            FROM outlet_settings
            WHERE outlet_id = $1
            "#,
        )
        .bind(device.outlet_id)
        .fetch_one(&mut *tx)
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

        let rules_snap = state.rules.read().await.clone();
        let active_slabs = rules_snap.active_tax_slabs_on(crate::services::rules::today_ist());
        payload["settings_bundle"] = serde_json::json!({
            "outlet_settings": settings,
            "tax_slabs": active_slabs,
            "platform_rules": rules_snap.rules,
            "order_channels": channels,
            "payment_methods": payment_methods,
            "kitchen_stations": stations,
            "cancellation_reasons": cancellation_reasons,
            "cooking_instructions": cooking_instructions,
        });
    }

    if cursors.1 > staff_since {
        payload["staff_bundle"] =
            load_staff_sync_bundle(&mut tx, device.tenant_id, device.outlet_id).await?;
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

    if cursors.4 > inventory_since
        && let Some(inventory_bundle) = crate::routes::inventory::load_inventory_bundle(&mut tx, device.outlet_id).await?
    {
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn custom_charges_validation_blocks_voluntary_auto_apply_and_taxable() {
        let auto_vol = json!([{
            "label": "Hospitality Contribution",
            "rate_type": "PERCENT_BPS",
            "rate_value": 500,
            "is_voluntary": true,
            "is_taxable": false,
            "default_applied": true,
            "channels": ["DINE_IN"],
            "section_ids": []
        }]);
        assert!(validate_custom_charges(&auto_vol).is_err());

        let taxable_vol = json!([{
            "label": "Guest Tip Option",
            "rate_type": "PERCENT_BPS",
            "rate_value": 500,
            "is_voluntary": true,
            "is_taxable": true,
            "default_applied": false,
            "channels": ["DINE_IN"]
        }]);
        assert!(validate_custom_charges(&taxable_vol).is_err());

        let sec_id = "01940000-0000-7000-8000-000000000001";
        let valid = json!([{
            "label": "Lounge Care",
            "rate_type": "PERCENT_BPS",
            "rate_value": 500,
            "is_voluntary": true,
            "is_taxable": false,
            "default_applied": false,
            "channels": ["dine_in"],
            "section_ids": [sec_id],
            "is_active": true
        }]);
        let cleaned = validate_custom_charges(&valid).unwrap();
        let row = &cleaned.as_array().unwrap()[0];
        assert_eq!(row["label"], "Lounge Care");
        assert_eq!(row["channels"][0], "DINE_IN");
        assert_eq!(row["section_ids"][0], sec_id);
        assert_eq!(row["default_applied"], false);
        assert_eq!(row["is_taxable"], false);
    }
}
