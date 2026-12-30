use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::Json;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use uuid::Uuid;

use crate::auth::StationAuth;
use crate::db::begin_admin_tx;
use crate::error::{AppError, AppResult};
use crate::routes::master_station::verify_station_pop;
use crate::routes::sync_bundles::{catalog, discounts, inventory, staff, tables};
use crate::services::outlet_defaults::ensure_outlet_defaults;
use crate::services::rules::today_ist;
use crate::state::AppState;

#[derive(Debug, Serialize, FromRow)]
struct OutletSettingsDto {
    outlet_id: Uuid,
    gst_registration_type: String,
    tax_pricing_mode: String,
    rounding_mode: String,
    discount_base: String,
    invoice_number_template: String,
    kot_prefix: String,
    kot_daily_reset: bool,
    session_ttl_hours: i16,
    kds_warning_minutes: i16,
    kds_overdue_minutes: i16,
    default_credit_term_days: i16,
    block_overdue_credit: bool,
    upi_vpa: Option<String>,
    upi_payee_name: Option<String>,
    receipt_header: String,
    receipt_footer: String,
    print_upi_qr: bool,
    auto_print_kot: bool,
    auto_print_bill: bool,
    receipt_show_hsn: bool,
    receipt_show_breakup: bool,
    bill_copies: i16,
    kot_show_guest_name: bool,
    require_void_reason: bool,
    custom_charges: serde_json::Value,
    inventory_mode: String,
    inventory_deduction_mode: String,
    auto_unavailable_on_zero_stock: bool,
    price_alert_threshold_bps: i32,
    version: i64,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, FromRow)]
struct OrderChannelDto {
    code: String,
    label: String,
    requires_table: bool,
    requires_address: bool,
    requires_phone: bool,
    is_active: bool,
    display_order: i16,
}

#[derive(Debug, Serialize, FromRow)]
struct PaymentMethodDto {
    code: String,
    name: String,
    is_credit_account: bool,
    requires_reference: bool,
    requires_customer: bool,
    is_active: bool,
    display_order: i16,
}

#[derive(Debug, Serialize, FromRow)]
struct KitchenStationDto {
    id: Uuid,
    outlet_id: Uuid,
    code: String,
    name: String,
    display_order: i16,
    is_active: bool,
    version: i64,
}

#[derive(Debug, Serialize, FromRow)]
struct SimpleReasonDto {
    id: Uuid,
    text: String,
    display_order: i16,
    is_active: bool,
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
struct SyncCursorsDto {
    settings_version: i64,
    staff_version: i64,
    catalog_version: i64,
    tables_version: i64,
    inventory_version: i64,
}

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
        "min_protocol_version": crate::protocol::MIN_SUPPORTED_PROTOCOL_VERSION,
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
              print_upi_qr, auto_print_kot, auto_print_bill,
              receipt_show_hsn, receipt_show_breakup, bill_copies, kot_show_guest_name, require_void_reason,
              custom_charges,
              inventory_mode, inventory_deduction_mode, auto_unavailable_on_zero_stock, price_alert_threshold_bps,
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

        let discounts_list =
            discounts::load_outlet_discounts_tx(&mut tx, device.tenant_id, device.outlet_id).await?;
        let rules_snap = state.rules.read().await.clone();
        let active_slabs = rules_snap.active_tax_slabs_on(today_ist());
        payload["settings_bundle"] = serde_json::json!({
            "outlet_settings": settings,
            "tax_slabs": active_slabs,
            "platform_rules": rules_snap.rules,
            "order_channels": channels,
            "payment_methods": payment_methods,
            "kitchen_stations": stations,
            "cancellation_reasons": cancellation_reasons,
            "cooking_instructions": cooking_instructions,
            "discounts": discounts_list,
        });
    }

    if cursors.1 > staff_since {
        payload["staff_bundle"] =
            staff::load_staff_sync_bundle(&mut tx, device.tenant_id, device.outlet_id).await?;
    }

    if cursors.2 > catalog_since {
        let catalog_bundle =
            catalog::load_catalog_bundle(&mut tx, device.tenant_id, device.outlet_id).await?;
        payload["catalog_bundle"] = serde_json::to_value(catalog_bundle)
            .map_err(|e| AppError::internal(format!("catalog serialize failed: {e}")))?;
    }

    if cursors.3 > tables_since {
        let tables_bundle = tables::load_tables_bundle(&mut tx, device.outlet_id).await?;
        payload["tables_bundle"] = serde_json::to_value(tables_bundle)
            .map_err(|e| AppError::internal(format!("tables serialize failed: {e}")))?;
    }

    if cursors.4 > inventory_since
        && let Some(inventory_bundle) =
            inventory::load_inventory_bundle(&mut tx, device.outlet_id).await?
    {
        payload["inventory_bundle"] = inventory_bundle;
    }

    tx.commit().await?;
    Ok(Json(payload))
}
