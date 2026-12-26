use axum::extract::State;
use axum::http::HeaderMap;
use axum::Json;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::auth::StationAuth;
use crate::db::begin_admin_tx;
use crate::error::{AppError, AppResult};
use crate::routes::master_station::verify_station_pop;
use crate::state::AppState;

const MAX_SYNC_BATCH: usize = 100;

#[derive(Debug, Deserialize)]
pub struct SyncPushRequest {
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

fn parse_ts(val: Option<&serde_json::Value>) -> DateTime<Utc> {
    if let Some(secs) = val.and_then(|v| v.as_i64()) {
        return DateTime::from_timestamp(secs, 0).unwrap_or_else(Utc::now);
    }
    if let Some(s) = val.and_then(|v| v.as_str())
        && let Ok(dt) = DateTime::parse_from_rfc3339(s)
    {
        return dt.with_timezone(&Utc);
    }
    Utc::now()
}

fn ledger_balance_delta(entry_type: &str, amount_minor: i64) -> i64 {
    match entry_type {
        "DEBIT_SALE" => amount_minor,
        "CREDIT_PAYMENT" => -amount_minor,
        _ => 0,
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
                  display_name         = EXCLUDED.display_name,
                  phone                = EXCLUDED.phone,
                  email                = EXCLUDED.email,
                  gstin                = EXCLUDED.gstin,
                  credit_limit_minor   = EXCLUDED.credit_limit_minor,
                  credit_balance_minor = EXCLUDED.credit_balance_minor,
                  is_credit_allowed    = EXCLUDED.is_credit_allowed,
                  is_blocked           = EXCLUDED.is_blocked,
                  notes                = EXCLUDED.notes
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
            .map_err(|e| e.to_string())?;
        }
        "CUSTOMER_LEDGER_ENTRY" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing ledger entry id")?;
            let customer_id = parse_uuid(payload.get("customer_id")).ok_or("Missing customer_id")?;
            let entry_type = str_or(payload.get("entry_type"), "ADJUSTMENT");
            let amount_minor = payload.get("amount_minor").and_then(|v| v.as_i64()).ok_or("Missing amount_minor")?;
            let inserted: Option<(Uuid,)> = sqlx::query_as(
                r#"
                INSERT INTO customer_ledger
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
            .bind(parse_ts(payload.get("created_at")))
            .fetch_optional(&mut **tx)
            .await
            .map_err(|e| e.to_string())?;

            // Apply balance delta ONLY when the ledger row is genuinely new (idempotent replay-safe).
            let delta = ledger_balance_delta(&entry_type, amount_minor);
            if inserted.is_some() && delta != 0 {
                sqlx::query(
                    "UPDATE customers SET credit_balance_minor = credit_balance_minor + $2 WHERE id = $1 AND tenant_id = $3",
                )
                .bind(customer_id)
                .bind(delta)
                .bind(device.tenant_id)
                .execute(&mut **tx)
                .await
                .map_err(|e| e.to_string())?;
            }
        }
        "RESERVATION_UPSERT" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing reservation id")?;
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
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(str_or(payload.get("guest_name"), "Guest"))
            .bind(str_or(payload.get("guest_phone"), ""))
            .bind(payload.get("party_size").and_then(|v| v.as_i64()).unwrap_or(2).clamp(1, 100) as i16)
            .bind(parse_ts(payload.get("reserved_for")))
            .bind(parse_uuid(payload.get("table_id")))
            .bind(str_or(payload.get("status"), "BOOKED"))
            .bind(str_or(payload.get("notes"), ""))
            .execute(&mut **tx)
            .await
            .map_err(|e| e.to_string())?;
        }
        "WAITLIST_UPSERT" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing waitlist id")?;
            sqlx::query(
                r#"
                INSERT INTO waitlist_entries
                  (id, tenant_id, outlet_id, guest_name, guest_phone, party_size, quoted_wait_min, table_id, status, notes)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                ON CONFLICT (id) DO UPDATE SET
                  guest_name      = EXCLUDED.guest_name,
                  guest_phone     = EXCLUDED.guest_phone,
                  party_size      = EXCLUDED.party_size,
                  quoted_wait_min = EXCLUDED.quoted_wait_min,
                  table_id        = EXCLUDED.table_id,
                  status          = EXCLUDED.status,
                  notes           = EXCLUDED.notes
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(str_or(payload.get("guest_name"), "Guest"))
            .bind(str_or(payload.get("guest_phone"), ""))
            .bind(payload.get("party_size").and_then(|v| v.as_i64()).unwrap_or(2).clamp(1, 100) as i16)
            .bind(payload.get("quoted_wait_min").and_then(|v| v.as_i64()).unwrap_or(15).clamp(0, 600) as i16)
            .bind(parse_uuid(payload.get("table_id")))
            .bind(str_or(payload.get("status"), "WAITING"))
            .bind(str_or(payload.get("notes"), ""))
            .execute(&mut **tx)
            .await
            .map_err(|e| e.to_string())?;
        }
        "ORDER_SNAPSHOT" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing order id")?;
            sqlx::query(
                r#"
                INSERT INTO orders
                  (id, tenant_id, outlet_id, device_id, order_number, channel_code, table_id, table_code,
                   customer_id, guest_name, guest_phone, delivery_address, status, merged_into_order_id,
                   discount_minor, charges_minor, notes, created_by_name, created_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
                ON CONFLICT (id) DO UPDATE SET
                  table_id             = EXCLUDED.table_id,
                  table_code           = EXCLUDED.table_code,
                  customer_id          = EXCLUDED.customer_id,
                  guest_name           = EXCLUDED.guest_name,
                  guest_phone          = EXCLUDED.guest_phone,
                  delivery_address     = EXCLUDED.delivery_address,
                  status               = EXCLUDED.status,
                  merged_into_order_id = EXCLUDED.merged_into_order_id,
                  discount_minor       = EXCLUDED.discount_minor,
                  charges_minor        = EXCLUDED.charges_minor,
                  notes                = EXCLUDED.notes
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(device.station_id)
            .bind(str_or(payload.get("order_number"), ""))
            .bind(str_or(payload.get("channel_code"), "DINE_IN"))
            .bind(parse_uuid(payload.get("table_id")))
            .bind(payload.get("table_code").and_then(|v| v.as_str()))
            .bind(parse_uuid(payload.get("customer_id")))
            .bind(str_or(payload.get("guest_name"), ""))
            .bind(str_or(payload.get("guest_phone"), ""))
            .bind(str_or(payload.get("delivery_address"), ""))
            .bind(str_or(payload.get("status"), "OPEN"))
            .bind(parse_uuid(payload.get("merged_into_order_id")))
            .bind(payload.get("discount_minor").and_then(|v| v.as_i64()).unwrap_or(0).max(0))
            .bind(payload.get("charges_minor").and_then(|v| v.as_i64()).unwrap_or(0).max(0))
            .bind(str_or(payload.get("notes"), ""))
            .bind(str_or(payload.get("created_by_name"), ""))
            .bind(parse_ts(payload.get("created_at")))
            .execute(&mut **tx)
            .await
            .map_err(|e| e.to_string())?;

            if let Some(items) = payload.get("items").and_then(|v| v.as_array()) {
                for it in items {
                    let Some(iid) = parse_uuid(it.get("id")) else {
                        continue;
                    };
                    sqlx::query(
                        r#"
                        INSERT INTO order_items
                          (id, tenant_id, outlet_id, order_id, item_id, item_name, category_name, dietary_type,
                           kitchen_station, unit_price_minor, qty_thousandths, invoiced_qty_th, tax_group_id,
                           tax_rate_bps, modifiers_json, note, is_complimentary, kot_status, void_reason, approved_by_name)
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
                        ON CONFLICT (id) DO UPDATE SET
                          unit_price_minor = EXCLUDED.unit_price_minor,
                          qty_thousandths  = EXCLUDED.qty_thousandths,
                          invoiced_qty_th  = EXCLUDED.invoiced_qty_th,
                          note             = EXCLUDED.note,
                          is_complimentary = EXCLUDED.is_complimentary,
                          kot_status       = EXCLUDED.kot_status,
                          void_reason      = EXCLUDED.void_reason,
                          approved_by_name = EXCLUDED.approved_by_name
                        "#,
                    )
                    .bind(iid)
                    .bind(device.tenant_id)
                    .bind(device.outlet_id)
                    .bind(id)
                    .bind(parse_uuid(it.get("item_id")))
                    .bind(str_or(it.get("item_name"), ""))
                    .bind(str_or(it.get("category_name"), ""))
                    .bind(str_or(it.get("dietary_type"), "VEG"))
                    .bind(str_or(it.get("kitchen_station"), "KITCHEN"))
                    .bind(it.get("unit_price_minor").and_then(|v| v.as_i64()).unwrap_or(0).max(0))
                    .bind(it.get("qty_thousandths").and_then(|v| v.as_i64()).unwrap_or(1000).max(0) as i32)
                    .bind(it.get("invoiced_qty_th").and_then(|v| v.as_i64()).unwrap_or(0).max(0) as i32)
                    .bind(parse_uuid(it.get("tax_group_id")))
                    .bind(it.get("tax_rate_bps").and_then(|v| v.as_i64()).unwrap_or(0) as i32)
                    .bind(it.get("modifiers_json").cloned().unwrap_or_else(|| serde_json::json!([])))
                    .bind(str_or(it.get("note"), ""))
                    .bind(it.get("is_complimentary").and_then(|v| v.as_bool()).unwrap_or(false))
                    .bind(str_or(it.get("kot_status"), "PENDING"))
                    .bind(it.get("void_reason").and_then(|v| v.as_str()))
                    .bind(it.get("approved_by_name").and_then(|v| v.as_str()))
                    .execute(&mut **tx)
                    .await
                    .map_err(|e| e.to_string())?;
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
            let items_json = payload.get("items_json").cloned();
            let kds_status = payload.get("kds_status").and_then(|v| v.as_str()).unwrap_or("PENDING");
            sqlx::query(
                r#"
                INSERT INTO kots
                  (id, tenant_id, outlet_id, order_id, kot_number, kot_type, kds_status, reprint_count, items_json, created_by_name, created_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9, '[]'::jsonb), $10, $11)
                ON CONFLICT (id) DO UPDATE SET
                  kds_status    = EXCLUDED.kds_status,
                  reprint_count = GREATEST(kots.reprint_count, EXCLUDED.reprint_count),
                  items_json    = CASE WHEN $9 IS NOT NULL AND jsonb_array_length($9) > 0 THEN $9 ELSE kots.items_json END
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(order_id)
            .bind(&kot_number)
            .bind(str_or(payload.get("kot_type"), "NEW"))
            .bind(kds_status)
            .bind(payload.get("reprint_count").and_then(|v| v.as_i64()).unwrap_or(0) as i32)
            .bind(items_json)
            .bind(str_or(payload.get("created_by_name"), ""))
            .bind(parse_ts(payload.get("created_at")))
            .execute(&mut **tx)
            .await
            .map_err(|e| e.to_string())?;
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
            sqlx::query(
                r#"
                INSERT INTO invoices
                  (id, tenant_id, outlet_id, order_id, invoice_number, invoice_type, split_group_id, split_label,
                   subtotal_minor, discount_minor, charges_minor, tax_minor, round_off_minor, grand_total_minor,
                   paid_minor, refunded_minor, tax_breakdown_json, lines_json, status, supply_type, buyer_tax_id,
                   customer_id, reprint_count, created_by_name, created_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
                ON CONFLICT (id) DO UPDATE SET
                  paid_minor     = GREATEST(invoices.paid_minor, EXCLUDED.paid_minor),
                  refunded_minor = GREATEST(invoices.refunded_minor, EXCLUDED.refunded_minor),
                  status         = CASE WHEN invoices.status = 'CANCELLED' THEN 'CANCELLED' ELSE EXCLUDED.status END,
                  supply_type    = EXCLUDED.supply_type,
                  buyer_tax_id   = COALESCE(EXCLUDED.buyer_tax_id, invoices.buyer_tax_id),
                  customer_id    = COALESCE(EXCLUDED.customer_id, invoices.customer_id),
                  reprint_count  = GREATEST(invoices.reprint_count, EXCLUDED.reprint_count)
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(order_id)
            .bind(&invoice_number)
            .bind(str_or(payload.get("invoice_type"), "BILL_OF_SUPPLY"))
            .bind(parse_uuid(payload.get("split_group_id")))
            .bind(payload.get("split_label").and_then(|v| v.as_str()))
            .bind(payload.get("subtotal_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("discount_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("charges_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("tax_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("round_off_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("grand_total_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("paid_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("refunded_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("tax_breakdown_json").cloned().unwrap_or_else(|| serde_json::json!([])))
            .bind(payload.get("lines_json").cloned().unwrap_or_else(|| serde_json::json!([])))
            .bind(str_or(payload.get("status"), "UNPAID"))
            .bind(str_or(payload.get("supply_type"), "B2C"))
            .bind(payload.get("buyer_tax_id").and_then(|v| v.as_str()))
            .bind(parse_uuid(payload.get("customer_id")))
            .bind(payload.get("reprint_count").and_then(|v| v.as_i64()).unwrap_or(0) as i32)
            .bind(str_or(payload.get("created_by_name"), ""))
            .bind(parse_ts(payload.get("created_at")))
            .execute(&mut **tx)
            .await
            .map_err(|e| e.to_string())?;
        }
        "PAYMENT_RECORD" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing payment id")?;
            let invoice_id = parse_uuid(payload.get("invoice_id")).ok_or("Missing invoice_id")?;
            let order_id = parse_uuid(payload.get("order_id")).ok_or("Missing order_id")?;
            sqlx::query(
                r#"
                INSERT INTO payments
                  (id, tenant_id, outlet_id, invoice_id, order_id, payment_type, tender_type, amount_minor,
                   tendered_minor, tip_minor, psp_ref, customer_id, created_by_name, created_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
                ON CONFLICT (id) DO NOTHING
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
            .bind(parse_ts(payload.get("created_at")))
            .execute(&mut **tx)
            .await
            .map_err(|e| e.to_string())?;
        }
        "AUDIT_LOG" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing audit id")?;
            sqlx::query(
                r#"
                INSERT INTO pos_audit_logs
                  (id, tenant_id, outlet_id, device_id, action, entity_type, entity_id,
                   actor_name, approved_by_name, reason, metadata_json, created_at)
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
            .bind(payload.get("metadata_json").cloned().unwrap_or_else(|| serde_json::json!({})))
            .bind(parse_ts(payload.get("created_at")))
            .execute(&mut **tx)
            .await
            .map_err(|e| e.to_string())?;
        }
        "SHIFT_RECORD" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing shift id")?;
            sqlx::query(
                r#"
                INSERT INTO cash_shifts
                  (id, tenant_id, outlet_id, device_id, opened_by_name, closed_by_name,
                   opening_cash_minor, cash_events_json, expected_cash_minor, counted_cash_minor,
                   variance_minor, status, opened_at, closed_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
                ON CONFLICT (id) DO UPDATE SET
                  closed_by_name      = EXCLUDED.closed_by_name,
                  cash_events_json    = EXCLUDED.cash_events_json,
                  expected_cash_minor = EXCLUDED.expected_cash_minor,
                  counted_cash_minor  = EXCLUDED.counted_cash_minor,
                  variance_minor      = EXCLUDED.variance_minor,
                  status              = EXCLUDED.status,
                  closed_at           = EXCLUDED.closed_at
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(device.station_id)
            .bind(str_or(payload.get("opened_by_name"), ""))
            .bind(payload.get("closed_by_name").and_then(|v| v.as_str()))
            .bind(payload.get("opening_cash_minor").and_then(|v| v.as_i64()).unwrap_or(0).max(0))
            .bind(payload.get("cash_events_json").cloned().unwrap_or_else(|| serde_json::json!([])))
            .bind(payload.get("expected_cash_minor").and_then(|v| v.as_i64()))
            .bind(payload.get("counted_cash_minor").and_then(|v| v.as_i64()))
            .bind(payload.get("variance_minor").and_then(|v| v.as_i64()))
            .bind(str_or(payload.get("status"), "OPEN"))
            .bind(parse_ts(payload.get("opened_at")))
            .bind(payload.get("closed_at").filter(|v| !v.is_null()).map(|v| parse_ts(Some(v))))
            .execute(&mut **tx)
            .await
            .map_err(|e| e.to_string())?;
        }
        "DAY_END_REPORT" => {
            let id = parse_uuid(payload.get("id")).ok_or("Missing day_end id")?;
            sqlx::query(
                r#"
                INSERT INTO day_end_reports
                  (id, tenant_id, outlet_id, device_id, business_date, bill_count, bill_seq_min,
                   bill_seq_max, grand_total_sum_minor, tax_total_minor, discount_total_minor,
                   tender_breakdown_json, denomination_json, expected_cash_minor, counted_cash_minor,
                   variance_minor, closed_by_name, created_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
                ON CONFLICT (id) DO NOTHING
                "#,
            )
            .bind(id)
            .bind(device.tenant_id)
            .bind(device.outlet_id)
            .bind(device.station_id)
            .bind(str_or(payload.get("business_date"), ""))
            .bind(payload.get("bill_count").and_then(|v| v.as_i64()).unwrap_or(0) as i32)
            .bind(payload.get("bill_seq_min").and_then(|v| v.as_str()))
            .bind(payload.get("bill_seq_max").and_then(|v| v.as_str()))
            .bind(payload.get("grand_total_sum_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("tax_total_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("discount_total_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("tender_breakdown_json").cloned().unwrap_or_else(|| serde_json::json!({})))
            .bind(payload.get("denomination_json").cloned().unwrap_or_else(|| serde_json::json!({})))
            .bind(payload.get("expected_cash_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("counted_cash_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(payload.get("variance_minor").and_then(|v| v.as_i64()).unwrap_or(0))
            .bind(str_or(payload.get("closed_by_name"), ""))
            .bind(parse_ts(payload.get("created_at")))
            .execute(&mut **tx)
            .await
            .map_err(|e| e.to_string())?;
        }
        other => return Err(format!("Unsupported sync event_type: {other}")),
    }
    Ok(())
}

/// Device-authenticated FIFO idempotent outbox push endpoint (`POST /api/v1/devices/sync/push`).
/// Uses per-event savepoints so one malformed event quarantines as DEAD_LETTER without blocking subsequent orders.
pub async fn sync_push(
    State(state): State<AppState>,
    headers: HeaderMap,
    device: StationAuth,
    Json(req): Json<SyncPushRequest>,
) -> AppResult<Json<SyncPushResponse>> {
    let now = Utc::now();
    verify_station_pop(&headers, device.station_id, &device.pubkey_b64, now.timestamp())?;
    if device.status != "ACTIVE" {
        return Err(AppError::forbidden("DEVICE_REVOKED", "Device is no longer active"));
    }
    if req.events.len() > MAX_SYNC_BATCH {
        return Err(AppError::bad_request(
            "BATCH_TOO_LARGE",
            format!("Maximum {MAX_SYNC_BATCH} outbox events per push request."),
        ));
    }

    let mut tx = begin_admin_tx(&state.db).await?;
    let mut results = Vec::with_capacity(req.events.len());

    for ev in &req.events {
        let already: Option<(String,)> = sqlx::query_as(
            "SELECT status FROM pos_sync_receipts WHERE client_event_id = $1",
        )
        .bind(ev.event_id)
        .fetch_optional(&mut *tx)
        .await?;
        if already.is_some() {
            results.push(SyncEventResult {
                event_id: ev.event_id,
                status: "DUPLICATE".into(),
                error: None,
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
                    INSERT INTO pos_sync_receipts
                      (client_event_id, tenant_id, outlet_id, device_id, event_type, status)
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
                    INSERT INTO pos_sync_receipts
                      (client_event_id, tenant_id, outlet_id, device_id, event_type, status, error_message)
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
