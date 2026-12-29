use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::auth::StationAuth;
use crate::db::begin_tenant_tx;
use crate::domain::india::validate_gstin;
use crate::error::{AppError, AppResult};
use crate::routes::master_station::verify_station_pop;
use crate::state::AppState;

const MAX_SYNC_BATCH: usize = 100;

#[derive(Debug, Deserialize)]
pub struct SyncPushRequest {
    #[serde(default)]
    pub protocol_version: Option<u32>,
    #[serde(default)]
    pub app_version: Option<String>,
    pub events: Vec<SyncOutboxEvent>,
}

#[derive(Debug, Deserialize)]
pub struct SyncOutboxEvent {
    pub event_id: Uuid,
    pub event_type: String,
    pub payload: serde_json::Value,
}

#[derive(Debug, Serialize)]
pub struct SyncEventResult {
    pub event_id: Uuid,
    pub status: String, // "ACK" | "DUPLICATE" | "QUARANTINED"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SyncPushResponse {
    pub results: Vec<SyncEventResult>,
}

fn parse_uuid(val: Option<&serde_json::Value>) -> Option<Uuid> {
    val.and_then(|v| v.as_str())
        .and_then(|s| Uuid::parse_str(s).ok())
}

fn parse_ts(val: Option<&serde_json::Value>) -> Result<DateTime<Utc>, String> {
    let Some(v) = val else {
        return Ok(Utc::now());
    };
    if v.is_null() {
        return Ok(Utc::now());
    }
    if let Some(secs) = v.as_i64() {
        return DateTime::from_timestamp(secs, 0)
            .ok_or_else(|| format!("Invalid unix timestamp: {secs}"));
    }
    if let Some(s) = v.as_str() {
        return DateTime::parse_from_rfc3339(s)
            .map(|dt| dt.with_timezone(&Utc))
            .map_err(|_| format!("Invalid RFC3339 timestamp: {s}"));
    }
    Err("Invalid timestamp value".into())
}

fn ledger_balance_delta(entry_type: &str, amount_minor: i64) -> i64 {
    match entry_type {
        "DEBIT_SALE" => amount_minor,
        "CREDIT_PAYMENT" => -amount_minor,
        "ADJUSTMENT" => amount_minor,
        _ => 0,
    }
}

fn db_sync_err(ctx: &str, err: sqlx::Error) -> String {
    tracing::error!("sync event failed ({ctx}): {err}");
    match &err {
        sqlx::Error::Database(db) if db.code().as_deref() == Some("23505") => format!("{ctx}: duplicate record"),
        sqlx::Error::Database(db) if db.code().as_deref() == Some("23503") => format!("{ctx}: referenced record missing"),
        sqlx::Error::Database(db) if db.code().as_deref() == Some("23514") => format!("{ctx}: invalid value"),
        _ => format!("{ctx}: database error"),
    }
}

fn str_or(val: Option<&serde_json::Value>, fallback: &str) -> String {
    val.and_then(|v| v.as_str()).unwrap_or(fallback).to_string()
}

async fn apply_event(
    tx: &mut Transaction<'_, Postgres>,
    device: &StationAuth,
    event_type: &str,
    payload: &serde_json::Value,
) -> Result<(), String> {
    match event_type {
        "CUSTOMER_UPSERT" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing customer id")?;
            let display_name = str_or(payload.get("display_name"), "");
            if display_name.trim().is_empty() {
                return Err("Customer display_name is required".into());
            }
            sqlx::query(
                r#"
                INSERT INTO customers
                  (id, tenant_id, outlet_id, display_name, phone, email, gstin,
                   credit_limit_minor, credit_balance_minor, is_credit_allowed, is_blocked, notes)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
                ON CONFLICT (id) DO UPDATE SET
                  display_name       = EXCLUDED.display_name,
                  phone              = EXCLUDED.phone,
                  email              = EXCLUDED.email,
                  gstin              = EXCLUDED.gstin,
                  credit_limit_minor = EXCLUDED.credit_limit_minor,
                  is_credit_allowed  = EXCLUDED.is_credit_allowed,
                  is_blocked         = EXCLUDED.is_blocked,
                  notes              = EXCLUDED.notes
                WHERE customers.tenant_id = EXCLUDED.tenant_id
                  AND customers.outlet_id = EXCLUDED.outlet_id
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(display_name.trim())
            .bind(str_or(payload.get("phone"), ""))
            .bind(payload.get("email").and_then(|v| v.as_str()))
            .bind(payload.get("gstin").and_then(|v| v.as_str()))
            .bind(payload.get("credit_limit_minor").and_then(|v| v.as_i64()).unwrap_or(0).max(0))
            .bind(payload.get("credit_balance_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("is_credit_allowed").and_then(|v| v.as_bool()).unwrap_or(false))
            .bind(payload.get("is_blocked").and_then(|v| v.as_bool()).unwrap_or(false))
            .bind(str_or(payload.get("notes"), ""))
            .execute(&mut **tx)
            .await
            .map_err(|e| db_sync_err(event_type, e))?;
            // On conflict, credit_balance_minor is owned exclusively by CUSTOMER_LEDGER_ENTRY deltas.
        }
        "CUSTOMER_LEDGER_ENTRY" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing ledger entry id")?;
            let customer_id = parse_uuid(payload.get("customer_id")).ok_or("Missing customer_id")?;
            let entry_type = str_or(payload.get("entry_type"), "ADJUSTMENT");
            let amount_minor = payload.get("amount_minor").and_then(|v| v.as_i64()).ok_or("Missing amount_minor")?;
            let created_at = parse_ts(payload.get("created_at"))?;
            let inserted: Option<(Uuid,)> = sqlx::query_as(
                r#"
                INSERT INTO customer_ledger_entries
                  (id, tenant_id, outlet_id, customer_id, entry_type, amount_minor, reference_id, notes, created_by_name, created_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                ON CONFLICT (id) DO NOTHING
                RETURNING id
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(customer_id)
            .bind(&entry_type)
            .bind(amount_minor)
            .bind(parse_uuid(payload.get("reference_id")))
            .bind(str_or(payload.get("notes"), ""))
            .bind(str_or(payload.get("created_by_name"), ""))
            .bind(created_at)
            .fetch_optional(&mut **tx)
            .await
            .map_err(|e| db_sync_err(event_type, e))?;

            // Apply balance delta ONLY when the ledger row is genuinely new (idempotent replay-safe).
            let delta = ledger_balance_delta(&entry_type, amount_minor);
            if inserted.is_some() && delta != 0 {
                sqlx::query(
                    "UPDATE customers SET credit_balance_minor = credit_balance_minor + $2 WHERE id = $1 AND tenant_id = $3 AND outlet_id = $4",
                )
                .bind(customer_id)
                .bind(delta)
                .bind(device.tenant_id)
                .bind(device.outlet_id)
                .execute(&mut **tx)
                .await
                .map_err(|e| db_sync_err(event_type, e))?;
            }
        }
        "RESERVATION_UPSERT" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing reservation id")?;
            let reserved_for = parse_ts(payload.get("reserved_for"))?;
            sqlx::query(
                r#"
                INSERT INTO reservations
                  (id, tenant_id, outlet_id, guest_name, guest_phone, party_size, reserved_for, table_id, status, notes)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                ON CONFLICT (id) DO UPDATE SET
                  guest_name   = EXCLUDED.guest_name,
                  guest_phone  = EXCLUDED.guest_phone,
                  party_size   = EXCLUDED.party_size,
                  reserved_for = EXCLUDED.reserved_for,
                  table_id     = EXCLUDED.table_id,
                  status       = EXCLUDED.status,
                  notes        = EXCLUDED.notes
                WHERE reservations.tenant_id = EXCLUDED.tenant_id
                  AND reservations.outlet_id = EXCLUDED.outlet_id
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(str_or(payload.get("guest_name"), "Guest"))
            .bind(str_or(payload.get("guest_phone"), ""))
            .bind(payload.get("party_size").and_then(|v| v.as_i64()).unwrap_or(2).clamp(1, 100) as i16)
            .bind(reserved_for)
            .bind(parse_uuid(payload.get("table_id")))
            .bind(str_or(payload.get("status"), "BOOKED"))
            .bind(str_or(payload.get("notes"), ""))
            .execute(&mut **tx)
            .await
            .map_err(|e| db_sync_err(event_type, e))?;
        }
        "WAITLIST_UPSERT" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing waitlist id")?;
            sqlx::query(
                r#"
                INSERT INTO waitlist_entries
                  (id, tenant_id, outlet_id, guest_name, guest_phone, party_size, quoted_wait_minutes, table_id, status, notes)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                ON CONFLICT (id) DO UPDATE SET
                  guest_name      = EXCLUDED.guest_name,
                  guest_phone     = EXCLUDED.guest_phone,
                  party_size      = EXCLUDED.party_size,
                  quoted_wait_minutes = EXCLUDED.quoted_wait_minutes,
                  table_id        = EXCLUDED.table_id,
                  status          = EXCLUDED.status,
                  notes           = EXCLUDED.notes
                WHERE waitlist_entries.tenant_id = EXCLUDED.tenant_id
                  AND waitlist_entries.outlet_id = EXCLUDED.outlet_id
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(str_or(payload.get("guest_name"), "Guest"))
            .bind(str_or(payload.get("guest_phone"), ""))
            .bind(payload.get("party_size").and_then(|v| v.as_i64()).unwrap_or(2).clamp(1, 100) as i16)
            .bind(payload.get("quoted_wait_minutes").and_then(|v| v.as_i64()).unwrap_or(15).clamp(0, 600) as i16)
            .bind(parse_uuid(payload.get("table_id")))
            .bind(str_or(payload.get("status"), "WAITING"))
            .bind(str_or(payload.get("notes"), ""))
            .execute(&mut **tx)
            .await
            .map_err(|e| db_sync_err(event_type, e))?;
        }
        "ORDER_SNAPSHOT" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing order id")?;
            let order_created_at = parse_ts(payload.get("created_at"))?;
            sqlx::query(
                r#"
                INSERT INTO orders
                  (id, tenant_id, outlet_id, station_id, order_number, order_channel_code, table_id, table_code,
                   customer_id, guest_name, guest_phone, delivery_address, status, parent_order_id, merged_into_order_id,
                   discount_minor, charges_minor, applied_charges, packing_waived, estimate_print_count, notes, created_by_name, created_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)
                ON CONFLICT (id) DO UPDATE SET
                  table_id             = EXCLUDED.table_id,
                  table_code           = EXCLUDED.table_code,
                  customer_id          = EXCLUDED.customer_id,
                  guest_name           = EXCLUDED.guest_name,
                  guest_phone          = EXCLUDED.guest_phone,
                  delivery_address     = EXCLUDED.delivery_address,
                  status               = EXCLUDED.status,
                  parent_order_id      = COALESCE(EXCLUDED.parent_order_id, orders.parent_order_id),
                  merged_into_order_id = EXCLUDED.merged_into_order_id,
                  discount_minor       = EXCLUDED.discount_minor,
                  charges_minor        = EXCLUDED.charges_minor,
                  applied_charges      = EXCLUDED.applied_charges,
                  packing_waived       = EXCLUDED.packing_waived,
                  estimate_print_count = GREATEST(orders.estimate_print_count, EXCLUDED.estimate_print_count),
                  notes                = EXCLUDED.notes
                WHERE orders.tenant_id = EXCLUDED.tenant_id
                  AND orders.outlet_id = EXCLUDED.outlet_id
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(device.station_id)
            .bind(str_or(payload.get("order_number"), ""))
            .bind(str_or(payload.get("order_channel_code"), "DINE_IN"))
            .bind(parse_uuid(payload.get("table_id")))
            .bind(payload.get("table_code").and_then(|v| v.as_str()))
            .bind(parse_uuid(payload.get("customer_id")))
            .bind(str_or(payload.get("guest_name"), ""))
            .bind(str_or(payload.get("guest_phone"), ""))
            .bind(str_or(payload.get("delivery_address"), ""))
            .bind(str_or(payload.get("status"), "OPEN"))
            .bind(parse_uuid(payload.get("parent_order_id")))
            .bind(parse_uuid(payload.get("merged_into_order_id")))
            .bind(payload.get("discount_minor").and_then(|v| v.as_i64()).unwrap_or(0).max(0))
            .bind(payload.get("charges_minor").and_then(|v| v.as_i64()).unwrap_or(0).max(0))
            .bind(payload.get("applied_charges").cloned().unwrap_or_else(|| serde_json::json!([])))
            .bind(payload.get("packing_waived").and_then(|v| v.as_bool()).unwrap_or(false))
            .bind(payload.get("estimate_print_count").and_then(|v| v.as_i64()).unwrap_or(0).max(0) as i32)
            .bind(str_or(payload.get("notes"), ""))
            .bind(str_or(payload.get("created_by_name"), ""))
            .bind(order_created_at)
            .execute(&mut **tx)
            .await
            .map_err(|e| db_sync_err(event_type, e))?;

            if let Some(items) = payload.get("items").and_then(|v| v.as_array()) {
                for it in items {
                    let Some(iid) = parse_uuid(it.get("id")) else {
                        continue;
                    };
                    sqlx::query(
                        r#"
                        INSERT INTO order_items
                          (id, tenant_id, outlet_id, order_id, menu_item_id, menu_item_variation_id, variation_name,
                           item_name, category_name, dietary_type, kitchen_station, unit_price_minor,
                           packing_charge_minor, packing_charge_mode, quantity_thousandths,
                           tax_rate_bps, is_tax_inclusive,
                           is_discountable, selected_modifiers, note, is_complimentary, kitchen_status,
                           void_reason, approved_by_name, kot_id)
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
                        ON CONFLICT (id) DO UPDATE SET
                          order_id             = EXCLUDED.order_id,
                          variation_name       = EXCLUDED.variation_name,
                          item_name            = EXCLUDED.item_name,
                          kitchen_station      = EXCLUDED.kitchen_station,
                          unit_price_minor     = EXCLUDED.unit_price_minor,
                          packing_charge_minor = EXCLUDED.packing_charge_minor,
                          packing_charge_mode  = EXCLUDED.packing_charge_mode,
                          quantity_thousandths = EXCLUDED.quantity_thousandths,
                          tax_rate_bps         = EXCLUDED.tax_rate_bps,
                          is_tax_inclusive     = EXCLUDED.is_tax_inclusive,
                          is_discountable      = EXCLUDED.is_discountable,
                          selected_modifiers   = EXCLUDED.selected_modifiers,
                          note                 = EXCLUDED.note,
                          is_complimentary     = EXCLUDED.is_complimentary,
                          kitchen_status       = EXCLUDED.kitchen_status,
                          void_reason          = EXCLUDED.void_reason,
                          approved_by_name     = EXCLUDED.approved_by_name,
                          kot_id               = COALESCE(EXCLUDED.kot_id, order_items.kot_id)
                        WHERE order_items.tenant_id = EXCLUDED.tenant_id
                          AND order_items.outlet_id = EXCLUDED.outlet_id
                        "#,
                    )
                    .bind(iid)
                    .bind(device.tenant_id)
                    .bind(device.outlet_id)
                    .bind(id)
                    .bind(parse_uuid(it.get("menu_item_id")))
                    .bind(parse_uuid(it.get("menu_item_variation_id")))
                    .bind(it.get("variation_name").and_then(|v| v.as_str()))
                    .bind(str_or(it.get("item_name"), ""))
                    .bind(str_or(it.get("category_name"), ""))
                    .bind(str_or(it.get("dietary_type"), "VEG"))
                    .bind(str_or(it.get("kitchen_station"), "KITCHEN"))
                    .bind(it.get("unit_price_minor").and_then(|v| v.as_i64()).unwrap_or(0).max(0))
                    .bind(it.get("packing_charge_minor").and_then(|v| v.as_i64()).unwrap_or(0).max(0))
                    .bind(str_or(it.get("packing_charge_mode"), "PER_ITEM"))
                    .bind(it.get("quantity_thousandths").and_then(|v| v.as_i64()).unwrap_or(1000).max(0) as i32)
                    .bind(it.get("tax_rate_bps").and_then(|v| v.as_i64()).unwrap_or(0) as i32)
                    .bind(it.get("is_tax_inclusive").and_then(|v| v.as_bool()))
                    .bind(it.get("is_discountable").and_then(|v| v.as_bool()).unwrap_or(true))
                    .bind(it.get("selected_modifiers").cloned().unwrap_or_else(|| serde_json::json!([])))
                    .bind(str_or(it.get("note"), ""))
                    .bind(it.get("is_complimentary").and_then(|v| v.as_bool()).unwrap_or(false))
                    .bind(str_or(it.get("kitchen_status"), "PENDING"))
                    .bind(it.get("void_reason").and_then(|v| v.as_str()))
                    .bind(it.get("approved_by_name").and_then(|v| v.as_str()))
                    .bind(parse_uuid(it.get("kot_id")))
                    .execute(&mut **tx)
                    .await
                    .map_err(|e| db_sync_err(event_type, e))?;
                }
            }
        }
        "KOT_RECORD" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing kot id")?;
            let order_id = parse_uuid(payload.get("order_id")).ok_or("Missing order_id")?;
            let kot_number = str_or(payload.get("kot_number"), "");
            if kot_number.trim().is_empty() {
                return Err("Missing kot_number".into());
            }
            let items = payload.get("items").cloned();
            let kitchen_status = payload.get("kitchen_status").and_then(|v| v.as_str()).unwrap_or("PENDING");
            let station_code = str_or(payload.get("station_code"), "KITCHEN").trim().to_ascii_uppercase();
            let station_code = if station_code.is_empty() { "KITCHEN".to_string() } else { station_code };
            let kot_created_at = parse_ts(payload.get("created_at"))?;
            sqlx::query(
                r#"
                INSERT INTO kitchen_order_tickets
                  (id, tenant_id, outlet_id, order_id, kot_number, station_code, kot_type, kitchen_status, reprint_count, items, created_by_name, created_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10, '[]'::jsonb), $11, $12)
                ON CONFLICT (id) DO UPDATE SET
                  order_id       = EXCLUDED.order_id,
                  kitchen_status = EXCLUDED.kitchen_status,
                  reprint_count  = GREATEST(kitchen_order_tickets.reprint_count, EXCLUDED.reprint_count),
                  items          = CASE WHEN $10 IS NOT NULL AND jsonb_array_length($10) > 0 THEN $10 ELSE kitchen_order_tickets.items END
                WHERE kitchen_order_tickets.tenant_id = EXCLUDED.tenant_id
                  AND kitchen_order_tickets.outlet_id = EXCLUDED.outlet_id
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(order_id)
            .bind(&kot_number)
            .bind(&station_code)
            .bind(str_or(payload.get("kot_type"), "NEW"))
            .bind(kitchen_status)
            .bind(payload.get("reprint_count").and_then(|v| v.as_i64()).unwrap_or(0) as i32)
            .bind(items)
            .bind(str_or(payload.get("created_by_name"), ""))
            .bind(kot_created_at)
            .execute(&mut **tx)
            .await
            .map_err(|e| db_sync_err(event_type, e))?;
        }
        "INVOICE_RECORD" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing invoice id")?;
            let order_id = parse_uuid(payload.get("order_id")).ok_or("Missing order_id")?;
            let invoice_number = str_or(payload.get("invoice_number"), "");
            if invoice_number.trim().is_empty() {
                return Err("Missing invoice_number".into());
            }
            if payload.get("grand_total_minor").and_then(|v| v.as_i64()).is_none() {
                return Err("Partial INVOICE_RECORD missing grand_total_minor".into());
            }
            let buyer_gstin = match payload
                .get("buyer_gstin")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(raw) => Some(
                    validate_gstin(raw)
                        .map(|(norm, _)| norm)
                        .map_err(|_| format!("Invalid buyer_gstin: {raw}"))?,
                ),
                None => None,
            };
            let orig_printed_at = match payload.get("original_printed_at").filter(|v| !v.is_null()) {
                Some(v) => Some(parse_ts(Some(v))?),
                None => None,
            };
            let inv_created_at = parse_ts(payload.get("created_at"))?;
            sqlx::query(
                r#"
                INSERT INTO invoices
                  (id, tenant_id, outlet_id, order_id, invoice_number, invoice_type,
                   subtotal_minor, discount_minor, charges_minor, charges_breakdown, tax_minor, round_off_minor, grand_total_minor,
                   paid_minor, refunded_minor, tax_breakdown, line_items, status, tax_regime, seller_tax_snapshot,
                   supply_type, buyer_gstin,
                   customer_id, original_invoice_id, refund_reason, reprint_count, original_printed_at,
                   created_by_name, created_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29)
                ON CONFLICT (id) DO UPDATE SET
                  paid_minor          = GREATEST(invoices.paid_minor, EXCLUDED.paid_minor),
                  refunded_minor      = GREATEST(invoices.refunded_minor, EXCLUDED.refunded_minor),
                  status              = CASE WHEN invoices.status = 'CANCELLED' THEN 'CANCELLED' ELSE EXCLUDED.status END,
                  supply_type         = EXCLUDED.supply_type,
                  buyer_gstin         = COALESCE(EXCLUDED.buyer_gstin, invoices.buyer_gstin),
                  customer_id         = COALESCE(EXCLUDED.customer_id, invoices.customer_id),
                  original_invoice_id = COALESCE(EXCLUDED.original_invoice_id, invoices.original_invoice_id),
                  refund_reason       = COALESCE(EXCLUDED.refund_reason, invoices.refund_reason),
                  reprint_count       = GREATEST(invoices.reprint_count, EXCLUDED.reprint_count),
                  original_printed_at = COALESCE(invoices.original_printed_at, EXCLUDED.original_printed_at)
                WHERE invoices.tenant_id = EXCLUDED.tenant_id
                  AND invoices.outlet_id = EXCLUDED.outlet_id
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(order_id)
            .bind(&invoice_number)
            .bind(str_or(payload.get("invoice_type"), "BILL_OF_SUPPLY"))
            .bind(payload.get("subtotal_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("discount_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("charges_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("charges_breakdown").cloned().unwrap_or_else(|| serde_json::json!([])))
            .bind(payload.get("tax_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("round_off_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("grand_total_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("paid_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("refunded_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("tax_breakdown").cloned().unwrap_or_else(|| serde_json::json!([])))
            .bind(payload.get("line_items").cloned().unwrap_or_else(|| serde_json::json!([])))
            .bind(str_or(payload.get("status"), "UNPAID"))
            .bind(str_or(payload.get("tax_regime"), "GST"))
            .bind(payload.get("seller_tax_snapshot").cloned().unwrap_or_else(|| serde_json::json!({})))
            .bind(str_or(payload.get("supply_type"), "B2C"))
            .bind(buyer_gstin)
            .bind(parse_uuid(payload.get("customer_id")))
            .bind(parse_uuid(payload.get("original_invoice_id")))
            .bind(payload.get("refund_reason").and_then(|v| v.as_str()))
            .bind(payload.get("reprint_count").and_then(|v| v.as_i64()).unwrap_or(0) as i32)
            .bind(orig_printed_at)
            .bind(str_or(payload.get("created_by_name"), ""))
            .bind(inv_created_at)
            .execute(&mut **tx)
            .await
            .map_err(|e| db_sync_err(event_type, e))?;
        }
        "PAYMENT_RECORD" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing payment id")?;
            let invoice_id = parse_uuid(payload.get("invoice_id")).ok_or("Missing invoice_id")?;
            let order_id = parse_uuid(payload.get("order_id")).ok_or("Missing order_id")?;
            let pay_created_at = parse_ts(payload.get("created_at"))?;
            sqlx::query(
                r#"
                INSERT INTO payments
                  (id, tenant_id, outlet_id, invoice_id, order_id, payment_type, tender_type, amount_minor,
                   tendered_minor, tip_minor, psp_ref, customer_id, created_by_name, created_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
                ON CONFLICT (id) DO UPDATE SET
                  tender_type = EXCLUDED.tender_type,
                  psp_ref     = COALESCE(EXCLUDED.psp_ref, payments.psp_ref)
                WHERE payments.tenant_id = EXCLUDED.tenant_id
                  AND payments.outlet_id = EXCLUDED.outlet_id
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(invoice_id)
            .bind(order_id)
            .bind(str_or(payload.get("payment_type"), "PAYMENT"))
            .bind(str_or(payload.get("tender_type"), "CASH"))
            .bind(payload.get("amount_minor").and_then(|v| v.as_i64()).unwrap_or(0).max(0))
            .bind(payload.get("tendered_minor").and_then(|v| v.as_i64()))
            .bind(payload.get("tip_minor").and_then(|v| v.as_i64()).unwrap_or(0).max(0))
            .bind(payload.get("psp_ref").and_then(|v| v.as_str()))
            .bind(parse_uuid(payload.get("customer_id")))
            .bind(str_or(payload.get("created_by_name"), ""))
            .bind(pay_created_at)
            .execute(&mut **tx)
            .await
            .map_err(|e| db_sync_err(event_type, e))?;
        }
        "AUDIT_LOG" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing audit id")?;
            let audit_created_at = parse_ts(payload.get("created_at"))?;
            sqlx::query(
                r#"
                INSERT INTO pos_audit_logs
                  (id, tenant_id, outlet_id, station_id, action, entity_type, entity_id,
                   actor_name, approved_by_name, reason, metadata, created_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
                ON CONFLICT (id) DO NOTHING
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(device.station_id)
            .bind(str_or(payload.get("action"), "EVENT"))
            .bind(str_or(payload.get("entity_type"), "order"))
            .bind(parse_uuid(payload.get("entity_id")))
            .bind(str_or(payload.get("actor_name"), ""))
            .bind(payload.get("approved_by_name").and_then(|v| v.as_str()))
            .bind(str_or(payload.get("reason"), ""))
            .bind(payload.get("metadata").cloned().unwrap_or_else(|| serde_json::json!({})))
            .bind(audit_created_at)
            .execute(&mut **tx)
            .await
            .map_err(|e| db_sync_err(event_type, e))?;
        }
        "SHIFT_RECORD" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing shift id")?;
            let opened_at = parse_ts(payload.get("opened_at"))?;
            let closed_at = match payload.get("closed_at").filter(|v| !v.is_null()) {
                Some(v) => Some(parse_ts(Some(v))?),
                None => None,
            };
            sqlx::query(
                r#"
                INSERT INTO cash_shifts
                  (id, tenant_id, outlet_id, station_id, opened_by_name, closed_by_name,
                   opening_cash_minor, cash_events, expected_cash_minor, counted_cash_minor,
                   variance_minor, status, opened_at, closed_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
                ON CONFLICT (id) DO UPDATE SET
                  closed_by_name      = EXCLUDED.closed_by_name,
                  cash_events         = EXCLUDED.cash_events,
                  expected_cash_minor = EXCLUDED.expected_cash_minor,
                  counted_cash_minor  = EXCLUDED.counted_cash_minor,
                  variance_minor      = EXCLUDED.variance_minor,
                  status              = EXCLUDED.status,
                  closed_at           = EXCLUDED.closed_at
                WHERE cash_shifts.tenant_id = EXCLUDED.tenant_id
                  AND cash_shifts.outlet_id = EXCLUDED.outlet_id
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(device.station_id)
            .bind(str_or(payload.get("opened_by_name"), ""))
            .bind(payload.get("closed_by_name").and_then(|v| v.as_str()))
            .bind(payload.get("opening_cash_minor").and_then(|v| v.as_i64()).unwrap_or(0).max(0))
            .bind(payload.get("cash_events").cloned().unwrap_or_else(|| serde_json::json!([])))
            .bind(payload.get("expected_cash_minor").and_then(|v| v.as_i64()))
            .bind(payload.get("counted_cash_minor").and_then(|v| v.as_i64()))
            .bind(payload.get("variance_minor").and_then(|v| v.as_i64()))
            .bind(str_or(payload.get("status"), "OPEN"))
            .bind(opened_at)
            .bind(closed_at)
            .execute(&mut **tx)
            .await
            .map_err(|e| db_sync_err(event_type, e))?;
        }
        "DAY_END_REPORT" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing day_end id")?;
            let bdate_raw = str_or(payload.get("business_date"), "");
            let business_date = chrono::NaiveDate::parse_from_str(bdate_raw.trim(), "%Y-%m-%d")
                .map_err(|_| format!("Invalid business_date '{bdate_raw}' (expected YYYY-MM-DD)"))?;
            let day_end_created_at = parse_ts(payload.get("created_at"))?;
            sqlx::query(
                r#"
                INSERT INTO day_end_reports
                  (id, tenant_id, outlet_id, station_id, business_date, bill_count, bill_seq_min,
                   bill_seq_max, grand_total_sum_minor, tax_total_minor, discount_total_minor,
                   tender_breakdown, cash_denominations, expected_cash_minor, counted_cash_minor,
                   variance_minor, closed_by_name, created_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
                ON CONFLICT (id) DO NOTHING
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(device.station_id)
            .bind(business_date)
            .bind(payload.get("bill_count").and_then(|v| v.as_i64()).unwrap_or(0) as i32)
            .bind(payload.get("bill_seq_min").and_then(|v| v.as_str()))
            .bind(payload.get("bill_seq_max").and_then(|v| v.as_str()))
            .bind(payload.get("grand_total_sum_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("tax_total_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("discount_total_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("tender_breakdown").cloned().unwrap_or_else(|| serde_json::json!({})))
            .bind(payload.get("cash_denominations").cloned().unwrap_or_else(|| serde_json::json!({})))
            .bind(payload.get("expected_cash_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("counted_cash_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("variance_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(str_or(payload.get("closed_by_name"), ""))
            .bind(day_end_created_at)
            .execute(&mut **tx)
            .await
            .map_err(|e| db_sync_err(event_type, e))?;
        }
        "STOCK_LEDGER_ENTRY" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing stock ledger id")?;
            let idemp_key = str_or(payload.get("idempotency_key"), "");
            let item_id = parse_uuid(payload.get("inventory_item_id")).ok_or("Missing inventory_item_id")?;
            let base_delta = payload.get("base_delta_th").and_then(|v| v.as_i64()).ok_or("Missing base_delta_th")?;
            let final_key = if idemp_key.is_empty() { id.to_string() } else { idemp_key.to_string() };
            let ledger_created_at = parse_ts(payload.get("created_at"))?;
            let inserted: Option<(Uuid,)> = sqlx::query_as(
                r#"
                INSERT INTO stock_ledger
                  (id, tenant_id, outlet_id, idempotency_key, inventory_item_id, movement_type,
                   unit_code, input_qty_th, base_delta_th, unit_cost_mp, total_cost_minor,
                   reference_type, reference_id, notes, actor_name, created_at)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
                ON CONFLICT (outlet_id, idempotency_key) DO NOTHING
                RETURNING id
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(&final_key)
            .bind(item_id)
            .bind(str_or(payload.get("movement_type"), "SALE_DEPLETION"))
            .bind(str_or(payload.get("unit_code"), "g"))
            .bind(payload.get("input_qty_th").and_then(|v| v.as_i64()).unwrap_or(base_delta))
            .bind(base_delta)
            .bind(payload.get("unit_cost_mp").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("total_cost_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(str_or(payload.get("reference_type"), "INVOICE"))
            .bind(parse_uuid(payload.get("reference_id")))
            .bind(str_or(payload.get("notes"), ""))
            .bind(str_or(payload.get("actor_name"), ""))
            .bind(ledger_created_at)
            .fetch_optional(&mut **tx)
            .await
            .map_err(|e| db_sync_err(event_type, e))?;

            if inserted.is_some() && base_delta != 0 {
                sqlx::query(
                    "UPDATE inventory_items SET current_stock_th = current_stock_th + $2, version = version + 1 WHERE id = $1 AND outlet_id = $3",
                )
                .bind(item_id)
                .bind(base_delta)
                .bind(device.outlet_id)
                .execute(&mut **tx)
                .await
                .map_err(|e| db_sync_err(event_type, e))?;
                sqlx::query(
                    "UPDATE outlet_sync_cursors SET inventory_version = inventory_version + 1 WHERE outlet_id = $1",
                )
                .bind(device.outlet_id)
                .execute(&mut **tx)
                .await
                .map_err(|e| db_sync_err(event_type, e))?;
            }
        }
        "WASTAGE_LOG" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing wastage id")?;
            let input_qty = payload.get("input_qty_th").and_then(|v| v.as_i64()).unwrap_or(1000).max(1);
            let base_qty = payload.get("base_qty_th").and_then(|v| v.as_i64()).unwrap_or(input_qty).max(1);
            let wastage_created_at = parse_ts(payload.get("created_at"))?;
            sqlx::query(
                r#"
                INSERT INTO wastage_logs
                  (id, tenant_id, outlet_id, inventory_item_id, menu_item_id, unit_code, input_qty_th, base_qty_th,
                   reason, cost_minor, notes, actor_name, created_at)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
                ON CONFLICT (id) DO NOTHING
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(parse_uuid(payload.get("inventory_item_id")))
            .bind(parse_uuid(payload.get("menu_item_id")))
            .bind(str_or(payload.get("unit_code"), "g"))
            .bind(input_qty)
            .bind(base_qty)
            .bind(str_or(payload.get("reason"), "OTHER"))
            .bind(payload.get("cost_minor").and_then(|v| v.as_i64()).unwrap_or(0).max(0))
            .bind(str_or(payload.get("notes"), ""))
            .bind(str_or(payload.get("actor_name"), ""))
            .bind(wastage_created_at)
            .execute(&mut **tx)
            .await
            .map_err(|e| db_sync_err(event_type, e))?;
        }
        other => return Err(format!("Unsupported sync event_type: {other}")),
    }
    Ok(())
}

/// Station-authenticated FIFO idempotent outbox push endpoint (`POST /api/v1/master-station/sync/push`).
/// Uses per-event savepoints so one malformed event quarantines as DEAD_LETTER without blocking subsequent orders.
pub async fn sync_push(
    State(state): State<AppState>,
    headers: HeaderMap,
    device: StationAuth,
    Json(req): Json<SyncPushRequest>,
) -> AppResult<Json<SyncPushResponse>> {
    let now = Utc::now();
    let _client_proto = crate::protocol::check_protocol_compat(&headers)?;
    if let Some(pv) = req.protocol_version
        && pv < crate::protocol::MIN_SUPPORTED_PROTOCOL_VERSION
    {
        return Err(AppError {
            status: axum::http::StatusCode::UPGRADE_REQUIRED,
            code: "PROTOCOL_UPGRADE_REQUIRED",
            message: "This terminal version is no longer supported. Please update the application.".to_string(),
        });
    }
    if let Some(ref req_id) = headers.get(crate::protocol::REQUEST_ID_HEADER).and_then(|v| v.to_str().ok()) {
        let client_app = req
            .app_version
            .as_deref()
            .or_else(|| headers.get(crate::protocol::APP_VERSION_HEADER).and_then(|v| v.to_str().ok()))
            .unwrap_or("unknown");
        tracing::debug!(
            request_id = %req_id,
            station_id = %device.station_id,
            client_app = %client_app,
            events = req.events.len(),
            "processing sync push batch"
        );
    }
    verify_station_pop(&headers, device.station_id, &device.pubkey_b64, now.timestamp())?;
    device.require_active()?;
    if req.events.len() > MAX_SYNC_BATCH {
        return Err(AppError::bad_request(
            "BATCH_TOO_LARGE",
            format!("Maximum {MAX_SYNC_BATCH} outbox events per push request."),
        ));
    }

    let mut tx = begin_tenant_tx(&state.db, device.tenant_id).await?;
    let mut results = Vec::with_capacity(req.events.len());

    for ev in &req.events {
        let already: Option<(String, Option<String>)> = sqlx::query_as(
            "SELECT status, error_message FROM sync_event_receipts WHERE client_event_id = $1 AND tenant_id = $2 AND outlet_id = $3",
        )
        .bind(ev.event_id)
        .bind(device.tenant_id)
        .bind(device.outlet_id)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some((prev_status, prev_err)) = already {
            results.push(SyncEventResult {
                event_id: ev.event_id,
                status: if prev_status == "DEAD_LETTER" {
                    "QUARANTINED".into()
                } else {
                    "DUPLICATE".into()
                },
                error: if prev_status == "DEAD_LETTER" { prev_err } else { None },
            });
            continue;
        }

        sqlx::query("SAVEPOINT sp_sync_event")
            .execute(&mut *tx)
            .await?;
        match apply_event(&mut tx, &device, &ev.event_type, &ev.payload).await {
            Ok(()) => {
                sqlx::query("RELEASE SAVEPOINT sp_sync_event")
                    .execute(&mut *tx)
                    .await?;
                sqlx::query(
                    r#"
                    INSERT INTO sync_event_receipts
                      (client_event_id, tenant_id, outlet_id, station_id, event_type, status)
                    VALUES ($1, $2, $3, $4, $5, 'ACK')
                    "#,
                )
                .bind(ev.event_id)
                .bind(device.tenant_id)
                .bind(device.outlet_id)
                .bind(device.station_id)
                .bind(&ev.event_type)
                .execute(&mut *tx)
                .await?;
                results.push(SyncEventResult {
                    event_id: ev.event_id,
                    status: "ACK".into(),
                    error: None,
                });
            }
            Err(err_msg) => {
                sqlx::query("ROLLBACK TO SAVEPOINT sp_sync_event")
                    .execute(&mut *tx)
                    .await?;
                sqlx::query("RELEASE SAVEPOINT sp_sync_event")
                    .execute(&mut *tx)
                    .await?;
                sqlx::query(
                    r#"
                    INSERT INTO sync_event_receipts
                      (client_event_id, tenant_id, outlet_id, station_id, event_type, status, error_message)
                    VALUES ($1, $2, $3, $4, $5, 'DEAD_LETTER', $6)
                    "#,
                )
                .bind(ev.event_id)
                .bind(device.tenant_id)
                .bind(device.outlet_id)
                .bind(device.station_id)
                .bind(&ev.event_type)
                .bind(&err_msg)
                .execute(&mut *tx)
                .await?;
                results.push(SyncEventResult {
                    event_id: ev.event_id,
                    status: "QUARANTINED".into(),
                    error: Some(err_msg),
                });
            }
        }
    }

    tx.commit().await?;
    Ok(Json(SyncPushResponse { results }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_unix_and_rfc3339_timestamps() {
        let from_unix = parse_ts(Some(&serde_json::json!(1_800_000_000)));
        assert_eq!(from_unix.timestamp(), 1_800_000_000);
        let from_rfc = parse_ts(Some(&serde_json::json!("2026-12-26T10:00:00Z")));
        assert_eq!(from_rfc.to_rfc3339(), "2026-12-26T10:00:00+00:00");
    }

    #[test]
    fn validates_uuid_extraction() {
        let id = Uuid::now_v7();
        assert_eq!(parse_uuid(Some(&serde_json::json!(id.to_string()))), Some(id));
        assert_eq!(parse_uuid(Some(&serde_json::json!("not-a-uuid"))), None);
        assert_eq!(parse_uuid(None), None);
    }

    #[test]
    fn computes_khata_ledger_balance_deltas() {
        assert_eq!(ledger_balance_delta("DEBIT_SALE", 50_000), 50_000);
        assert_eq!(ledger_balance_delta("CREDIT_PAYMENT", 20_000), -20_000);
        assert_eq!(ledger_balance_delta("ADJUSTMENT", 10_000), 0);
    }
}
