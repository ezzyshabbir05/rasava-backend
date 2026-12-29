use axum::extract::{Path, Query, State};
use axum::Json;
use chrono::{DateTime, FixedOffset, Timelike, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use uuid::Uuid;

use crate::auth::TenantUser;
use crate::db::begin_tenant_tx;
use crate::error::AppResult;
use crate::routes::reports::parse_ist_date_range;
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct AnalyticsQuery {
    pub from: Option<String>,
    pub to: Option<String>,
    pub outlet_ids: Option<String>,
}

/// Resolves HSN/SAC for a menu item line using the configured platform default SAC code.
/// Explicit item code wins; missing items fall back to `default_sac` and are surfaced in
/// `missing_hsn_items` for CA review before filing.
pub fn resolve_hsn_sac(
    explicit: Option<&str>,
    item_kind: Option<&str>,
    default_sac: &str,
) -> (String, String, bool) {
    if let Some(code) = explicit.map(str::trim).filter(|s| !s.is_empty()) {
        return ("EXPLICIT".to_string(), code.to_string(), false);
    }
    let fallback = if default_sac.trim().is_empty() {
        "996331"
    } else {
        default_sac.trim()
    };
    let is_packaged = item_kind
        .map(|k| k.eq_ignore_ascii_case("PACKAGED"))
        .unwrap_or(false);
    if is_packaged {
        ("MISSING_PACKAGED".to_string(), fallback.to_string(), true)
    } else {
        (format!("FALLBACK_{fallback}"), fallback.to_string(), true)
    }
}

/// Pure CSV cell escaper (RFC 4180).
pub fn csv_escape(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

// =====================================================================
// Head Office Consolidated Brand Analytics
// =====================================================================

pub async fn ho_reports_summary(
    State(state): State<AppState>,
    user: TenantUser,
    Query(q): Query<AnalyticsQuery>,
) -> AppResult<Json<Value>> {
    let (from_s, to_s, start, end) = parse_ist_date_range(q.from.as_deref(), q.to.as_deref(), Utc::now())?;
    let filter_ids: Option<Vec<Uuid>> = q.outlet_ids.as_deref().map(|csv| {
        csv.split(',')
            .filter_map(|s| Uuid::parse_str(s.trim()).ok())
            .collect()
    });

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let outlet_rows: Vec<(Uuid, String, String, String, i64, i64, i64, i64, i64, i64)> = sqlx::query_as(
        r#"
        SELECT
          o.id, o.outlet_code, o.trade_name, o.city,
          COUNT(i.id) FILTER (WHERE i.status <> 'CANCELLED' AND i.invoice_type <> 'CREDIT_NOTE')::bigint AS bill_count,
          COALESCE(SUM(i.grand_total_minor) FILTER (WHERE i.status <> 'CANCELLED' AND i.invoice_type <> 'CREDIT_NOTE'), 0)::bigint AS gross_sales_minor,
          COALESCE(SUM(i.tax_minor) FILTER (WHERE i.status <> 'CANCELLED' AND i.invoice_type <> 'CREDIT_NOTE'), 0)::bigint AS tax_minor,
          COALESCE(SUM(i.discount_minor) FILTER (WHERE i.status <> 'CANCELLED' AND i.invoice_type <> 'CREDIT_NOTE'), 0)::bigint AS discount_minor,
          COALESCE(SUM(i.grand_total_minor) FILTER (WHERE i.invoice_type = 'CREDIT_NOTE'), 0)::bigint AS refund_minor,
          COUNT(i.id) FILTER (WHERE i.status = 'CANCELLED')::bigint AS cancelled_count
        FROM outlets o
        LEFT JOIN invoices i
          ON i.outlet_id = o.id AND i.created_at >= $1 AND i.created_at < $2
        WHERE o.is_active = TRUE
          AND ($3::uuid[] IS NULL OR o.id = ANY($3))
        GROUP BY o.id, o.outlet_code, o.trade_name, o.city
        ORDER BY gross_sales_minor DESC
        "#,
    )
    .bind(start)
    .bind(end)
    .bind(filter_ids.as_deref())
    .fetch_all(&mut *tx)
    .await?;

    let cogs_rows: Vec<(Uuid, i64)> = sqlx::query_as(
        r#"
        SELECT outlet_id, COALESCE(SUM(CASE WHEN movement_type = 'SALE_DEPLETION' THEN total_cost_minor WHEN movement_type = 'REFUND_RESTOCK' THEN -total_cost_minor ELSE 0 END), 0)::bigint
        FROM stock_ledger
        WHERE created_at >= $1 AND created_at < $2
        GROUP BY outlet_id
        "#,
    )
    .bind(start)
    .bind(end)
    .fetch_all(&mut *tx)
    .await?;

    let daily_rows: Vec<(String, i64, i64)> = sqlx::query_as(
        r#"
        SELECT
          to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day_ist,
          COUNT(*)::bigint,
          COALESCE(SUM(grand_total_minor), 0)::bigint
        FROM invoices
        WHERE status <> 'CANCELLED' AND invoice_type <> 'CREDIT_NOTE'
          AND created_at >= $1 AND created_at < $2
          AND ($3::uuid[] IS NULL OR outlet_id = ANY($3))
        GROUP BY day_ist
        ORDER BY day_ist ASC
        "#,
    )
    .bind(start)
    .bind(end)
    .bind(filter_ids.as_deref())
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    let cogs_map: BTreeMap<Uuid, i64> = cogs_rows.into_iter().collect();
    let mut total_bills = 0i64;
    let mut total_gross = 0i64;
    let mut total_tax = 0i64;
    let mut total_disc = 0i64;
    let mut total_refunds = 0i64;
    let mut total_cancelled = 0i64;
    let mut total_cogs = 0i64;

    let rankings: Vec<Value> = outlet_rows
        .into_iter()
        .map(|r| {
            let cogs = cogs_map.get(&r.0).copied().unwrap_or(0).max(0);
            let net = (r.5 - r.6).max(0);
            let avg_bill = if r.4 > 0 { r.5 / r.4 } else { 0 };
            let food_cost_pct = if net > 0 { (cogs as f64 * 100.0 / net as f64 * 10.0).round() / 10.0 } else { 0.0 };
            total_bills += r.4;
            total_gross += r.5;
            total_tax += r.6;
            total_disc += r.7;
            total_refunds += r.8;
            total_cancelled += r.9;
            total_cogs += cogs;
            json!({
                "outlet_id": r.0,
                "outlet_code": r.1,
                "trade_name": r.2,
                "city": r.3,
                "bill_count": r.4,
                "gross_sales_minor": r.5,
                "net_sales_minor": net,
                "tax_minor": r.6,
                "discount_minor": r.7,
                "refund_minor": r.8,
                "cancelled_count": r.9,
                "avg_bill_minor": avg_bill,
                "cogs_minor": cogs,
                "food_cost_pct": food_cost_pct,
            })
        })
        .collect();

    let total_net = (total_gross - total_tax).max(0);
    let brand_food_cost_pct = if total_net > 0 {
        (total_cogs as f64 * 100.0 / total_net as f64 * 10.0).round() / 10.0
    } else {
        0.0
    };

    Ok(Json(json!({
        "from_date": from_s,
        "to_date": to_s,
        "bill_count": total_bills,
        "gross_sales_minor": total_gross,
        "net_sales_minor": total_net,
        "tax_total_minor": total_tax,
        "discount_total_minor": total_disc,
        "refund_total_minor": total_refunds,
        "cancelled_count": total_cancelled,
        "avg_bill_minor": if total_bills > 0 { total_gross / total_bills } else { 0 },
        "cogs_minor": total_cogs,
        "food_cost_pct": brand_food_cost_pct,
        "outlets": rankings,
        "daily": daily_rows.into_iter().map(|d| json!({
            "date": d.0, "bill_count": d.1, "gross_sales_minor": d.2
        })).collect::<Vec<_>>(),
    })))
}

pub async fn ho_audit_feed(
    State(state): State<AppState>,
    user: TenantUser,
    Query(q): Query<AnalyticsQuery>,
) -> AppResult<Json<Vec<Value>>> {
    let (_, _, start, end) = parse_ist_date_range(q.from.as_deref(), q.to.as_deref(), Utc::now())?;
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, String, String, String, String, Option<String>, String, Value, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT l.id, o.trade_name, l.action, l.entity_type, l.actor_name,
               l.approved_by_name, l.reason, l.metadata, l.created_at
        FROM pos_audit_logs l
        JOIN outlets o ON o.id = l.outlet_id
        WHERE l.created_at >= $1 AND l.created_at < $2
          AND l.action IN ('VOID_ITEM', 'COMP_ITEM', 'ORDER_DISCOUNT', 'CHARGE_WAIVED', 'ESTIMATE_REPRINTED', 'REPRINT', 'BILL_REPRINT', 'CANCEL_INVOICE', 'REOPEN_ORDER', 'REOPEN_TABLE', 'CHANGE_TENDER', 'CREDIT_NOTE', 'INVOICE_REFUNDED', 'MERGE_ORDER', 'TRANSFER_ITEMS')
        ORDER BY l.created_at DESC
        LIMIT 200
        "#,
    )
    .bind(start)
    .bind(end)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0, "outlet_name": r.1, "action": r.2, "entity_type": r.3,
        "actor_name": r.4, "approved_by_name": r.5, "reason": r.6,
        "metadata": r.7, "created_at": r.8,
    })).collect()))
}

// =====================================================================
// GSTR-1 Export (B2B, B2CS, CDNR/CDNUR, HSN Summary w/ SAC 996331 Fallback, Docs)
// =====================================================================

pub async fn get_gstr1_report(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<AnalyticsQuery>,
) -> AppResult<Json<Value>> {
    let default_sac = state.rules.read().await.default_sac_code();
    let (from_s, to_s, start, end) = parse_ist_date_range(q.from.as_deref(), q.to.as_deref(), Utc::now())?;
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;

    let outlet_state: String = sqlx::query_scalar::<_, Option<String>>(
        "SELECT gst_state_code FROM outlets WHERE id = $1",
    )
    .bind(outlet_id)
    .fetch_one(&mut *tx)
    .await?
    .unwrap_or_default();

    let invoices: Vec<(String, String, String, Option<String>, Option<String>, i64, i64, i64, Value, Value, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT invoice_number, invoice_type, supply_type, buyer_gstin,
               (SELECT orig.invoice_number FROM invoices orig WHERE orig.id = invoices.original_invoice_id),
               subtotal_minor, tax_minor, grand_total_minor, tax_breakdown, line_items,
               status, created_at
        FROM invoices
        WHERE outlet_id = $1 AND tax_regime = 'GST' AND created_at >= $2 AND created_at < $3
        ORDER BY created_at ASC
        "#,
    )
    .bind(outlet_id)
    .bind(start)
    .bind(end)
    .fetch_all(&mut *tx)
    .await?;

    // Map menu item IDs -> explicit HSN/SAC and item_kind (PREPARED vs PACKAGED)
    let item_hsn_rows: Vec<(Uuid, String, Option<String>, String)> = sqlx::query_as(
        "SELECT id, name, hsn_sac_code, item_kind FROM menu_items WHERE outlet_id = $1",
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    let mut item_meta: BTreeMap<String, (String, Option<String>, String)> = BTreeMap::new();
    for (id, name, hsn, kind) in item_hsn_rows {
        item_meta.insert(id.to_string(), (name, hsn, kind));
    }

    let mut b2b = Vec::new();
    let mut b2cs_map: BTreeMap<(String, i64), (i64, i64)> = BTreeMap::new();
    let mut cdnr = Vec::new();
    let mut cdnur = Vec::new();
    let mut hsn_map: BTreeMap<(String, i64), (i64, i64, i64, i64)> = BTreeMap::new(); // (qty_th, taxable, tax, total)
    let mut missing_hsn_items: BTreeMap<String, Value> = BTreeMap::new();

    let mut doc_min: Option<String> = None;
    let mut doc_max: Option<String> = None;
    let mut doc_total = 0i64;
    let mut doc_cancelled = 0i64;
    let mut cn_count = 0i64;

    for (inv_no, inv_type, supply, buyer_gstin, orig_no, _subtotal, tax_total, grand, breakdown, line_items, status, created_at) in invoices {
        let ist = FixedOffset::east_opt(5 * 3600 + 1800).expect("IST");
        let date_str = created_at.with_timezone(&ist).format("%d-%m-%Y").to_string();

        if status == "CANCELLED" {
            if inv_type != "CREDIT_NOTE" {
                doc_total += 1;
                if doc_min.is_none() {
                    doc_min = Some(inv_no.clone());
                }
                doc_max = Some(inv_no.clone());
                doc_cancelled += 1;
            }
            continue;
        }

        if inv_type == "CREDIT_NOTE" {
            cn_count += 1;
            let entry = json!({
                "note_number": inv_no,
                "note_date": date_str,
                "original_invoice_number": orig_no,
                "buyer_gstin": buyer_gstin,
                "taxable_minor": (grand - tax_total).max(0),
                "tax_minor": tax_total,
                "note_value_minor": grand,
            });
            if supply == "B2B" && buyer_gstin.is_some() {
                cdnr.push(entry);
            } else {
                cdnur.push(entry);
            }
            continue;
        }

        doc_total += 1;
        if doc_min.is_none() {
            doc_min = Some(inv_no.clone());
        }
        doc_max = Some(inv_no.clone());

        // Compute net taxable value (works accurately for both INCLUSIVE and EXCLUSIVE pricing modes).
        let taxable_value = (grand - tax_total).max(0);
        // Derive effective invoice rate (without summing CGST+SGST rate_bps twice per slab).
        let mut combined_rate_bps = 0i64;
        if let Some(arr) = breakdown.as_array() {
            let mut seen_rates = std::collections::BTreeSet::new();
            let mut cgst_sgst_total_bps = 0i64;
            for e in arr {
                let code = e.get("code").or_else(|| e.get("name")).and_then(|v| v.as_str()).unwrap_or("").to_ascii_uppercase();
                let rb = e.get("rate_bps").and_then(|v| v.as_i64()).unwrap_or(0);
                if rb <= 0 { continue; }
                if code.contains("CGST") || code.contains("SGST") || code.contains("IGST") {
                    if seen_rates.insert((code, rb)) {
                        cgst_sgst_total_bps += rb;
                    }
                } else {
                    combined_rate_bps = combined_rate_bps.max(rb);
                }
            }
            if combined_rate_bps == 0 {
                combined_rate_bps = cgst_sgst_total_bps;
            }
        }
        if combined_rate_bps == 0 && taxable_value > 0 && tax_total > 0 {
            combined_rate_bps = ((tax_total as i128 * 10_000 + taxable_value as i128 / 2) / taxable_value as i128) as i64;
        }

        if supply == "B2B" && let Some(ref bg) = buyer_gstin {
            b2b.push(json!({
                "invoice_number": inv_no,
                "invoice_date": date_str,
                "buyer_gstin": bg,
                "place_of_supply": bg.get(0..2).unwrap_or(&outlet_state),
                "rate_pct": combined_rate_bps as f64 / 100.0,
                "taxable_minor": taxable_value,
                "tax_minor": tax_total,
                "invoice_value_minor": grand,
            }));
        } else {
            let slot = b2cs_map.entry((outlet_state.clone(), combined_rate_bps)).or_insert((0, 0));
            slot.0 += taxable_value;
            slot.1 += tax_total;
        }

        if let Some(lines) = line_items.as_array() {
            for ln in lines {
                if ln.get("is_complimentary").and_then(|v| v.as_bool()).unwrap_or(false) {
                    continue;
                }
                let qty_th = ln.get("quantity_thousandths").and_then(|v| v.as_i64()).unwrap_or(0);
                let amt = ln.get("taxable_minor")
                    .or_else(|| ln.get("amount_minor"))
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                let line_rate = ln.get("tax_rate_bps")
                    .and_then(|v| v.as_i64())
                    .filter(|&r| r >= 0)
                    .unwrap_or(combined_rate_bps);
                let item_name = ln.get("item_name").and_then(|v| v.as_str()).unwrap_or("Item");
                let explicit_hsn = ln.get("menu_item_id")
                    .and_then(|v| v.as_str())
                    .and_then(|id| item_meta.get(id));
                let (hsn_source, hsn_code, is_fallback) = match explicit_hsn {
                    Some((_n, hsn, kind)) => resolve_hsn_sac(hsn.as_deref(), Some(kind.as_str()), &default_sac),
                    None => resolve_hsn_sac(None, None, &default_sac),
                };
                if is_fallback {
                    missing_hsn_items.entry(item_name.to_string()).or_insert_with(|| json!({
                        "item_name": item_name,
                        "status": hsn_source,
                        "applied_code": hsn_code,
                    }));
                }
                let line_tax = ((amt as i128 * line_rate as i128 + 5000) / 10_000) as i64;
                let slot = hsn_map.entry((hsn_code, line_rate)).or_insert((0, 0, 0, 0));
                slot.0 += qty_th;
                slot.1 += amt;
                slot.2 += line_tax;
                slot.3 += amt + line_tax;
            }
        }
    }

    let b2cs: Vec<Value> = b2cs_map
        .into_iter()
        .map(|((pos, rate_bps), (taxable, tax))| json!({
            "place_of_supply": pos,
            "rate_pct": rate_bps as f64 / 100.0,
            "taxable_minor": taxable,
            "tax_minor": tax,
            "cgst_minor": tax / 2,
            "sgst_minor": tax - (tax / 2),
        }))
        .collect();

    let hsn: Vec<Value> = hsn_map
        .into_iter()
        .map(|((code, rate_bps), (qty_th, taxable, tax, total))| json!({
            "hsn_sac": code,
            "rate_pct": rate_bps as f64 / 100.0,
            "quantity_thousandths": qty_th,
            "taxable_minor": taxable,
            "tax_minor": tax,
            "total_value_minor": total,
        }))
        .collect();

    Ok(Json(json!({
        "from_date": from_s,
        "to_date": to_s,
        "place_of_supply": outlet_state,
        "b2b": b2b,
        "b2cs": b2cs,
        "cdnr": cdnr,
        "cdnur": cdnur,
        "hsn": hsn,
        "missing_hsn_items": missing_hsn_items.into_values().collect::<Vec<_>>(),
        "docs": {
            "invoice_from": doc_min,
            "invoice_to": doc_max,
            "total_issued": doc_total,
            "cancelled": doc_cancelled,
            "credit_notes_issued": cn_count,
        },
    })))
}

// =====================================================================
// Void / Comp / Discount Leakage Report
// =====================================================================

pub async fn get_leakage_report(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<AnalyticsQuery>,
) -> AppResult<Json<Value>> {
    let (from_s, to_s, start, end) = parse_ist_date_range(q.from.as_deref(), q.to.as_deref(), Utc::now())?;
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;

    let totals: (i64, i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
          COALESCE(SUM(discount_minor) FILTER (WHERE status <> 'CANCELLED' AND invoice_type <> 'CREDIT_NOTE'), 0)::bigint,
          COALESCE(SUM(grand_total_minor) FILTER (WHERE status = 'CANCELLED'), 0)::bigint,
          COALESCE(SUM(grand_total_minor) FILTER (WHERE invoice_type = 'CREDIT_NOTE'), 0)::bigint,
          COALESCE(SUM(reprint_count) FILTER (WHERE status <> 'CANCELLED'), 0)::bigint
        FROM invoices
        WHERE outlet_id = $1 AND created_at >= $2 AND created_at < $3
        "#,
    )
    .bind(outlet_id).bind(start).bind(end).fetch_one(&mut *tx).await?;

    let item_leakage: (i64, i64) = sqlx::query_as(
        r#"
        SELECT
          COUNT(*) FILTER (WHERE kitchen_status = 'VOID')::bigint,
          COALESCE(SUM((unit_price_minor * quantity_thousandths) / 1000) FILTER (WHERE is_complimentary = TRUE AND kitchen_status <> 'VOID'), 0)::bigint
        FROM order_items
        WHERE outlet_id = $1 AND created_at >= $2 AND created_at < $3
        "#,
    )
    .bind(outlet_id).bind(start).bind(end).fetch_one(&mut *tx).await?;

    let by_actor: Vec<(String, String, i64)> = sqlx::query_as(
        r#"
        SELECT actor_name, action, COUNT(*)::bigint
        FROM pos_audit_logs
        WHERE outlet_id = $1 AND created_at >= $2 AND created_at < $3
          AND action IN ('VOID_ITEM', 'COMP_ITEM', 'ORDER_DISCOUNT', 'CHARGE_WAIVED', 'ESTIMATE_REPRINTED', 'REPRINT', 'BILL_REPRINT', 'CANCEL_INVOICE', 'REOPEN_ORDER', 'REOPEN_TABLE', 'CHANGE_TENDER', 'CREDIT_NOTE', 'INVOICE_REFUNDED')
        GROUP BY actor_name, action
        ORDER BY COUNT(*) DESC
        LIMIT 100
        "#,
    )
    .bind(outlet_id).bind(start).bind(end).fetch_all(&mut *tx).await?;
    tx.commit().await?;

    Ok(Json(json!({
        "from_date": from_s,
        "to_date": to_s,
        "discount_total_minor": totals.0,
        "cancelled_bills_minor": totals.1,
        "refund_credit_notes_minor": totals.2,
        "total_reprints": totals.3,
        "voided_items_count": item_leakage.0,
        "complimentary_value_minor": item_leakage.1,
        "by_actor": by_actor.into_iter().map(|r| json!({
            "actor_name": r.0, "action": r.1, "event_count": r.2
        })).collect::<Vec<_>>(),
    })))
}

// =====================================================================
// Peak-Hour Heatmap (7 Days × 24 Hours IST)
// =====================================================================

pub async fn get_peak_hours(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<AnalyticsQuery>,
) -> AppResult<Json<Value>> {
    let (from_s, to_s, start, end) = parse_ist_date_range(q.from.as_deref(), q.to.as_deref(), Utc::now())?;
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(DateTime<Utc>, i64)> = sqlx::query_as(
        "SELECT created_at, grand_total_minor FROM invoices WHERE outlet_id = $1 AND status <> 'CANCELLED' AND invoice_type <> 'CREDIT_NOTE' AND created_at >= $2 AND created_at < $3",
    )
    .bind(outlet_id).bind(start).bind(end).fetch_all(&mut *tx).await?;
    tx.commit().await?;

    let ist = FixedOffset::east_opt(5 * 3600 + 1800).expect("IST");
    let mut buckets: BTreeMap<(u32, u32), (i64, i64)> = BTreeMap::new(); // (dow 0=Sun..6=Sat, hour 0..23) -> (bills, sales)
    for (ts, grand) in rows {
        let local = ts.with_timezone(&ist);
        let dow = chrono::Datelike::weekday(&local).num_days_from_sunday();
        let hr = local.hour();
        let slot = buckets.entry((dow, hr)).or_insert((0, 0));
        slot.0 += 1;
        slot.1 += grand;
    }

    let mut max_sales = 0i64;
    let mut cells = Vec::new();
    for ((dow, hr), (cnt, sales)) in buckets {
        if sales > max_sales { max_sales = sales; }
        cells.push(json!({ "day_of_week": dow, "hour_ist": hr, "bill_count": cnt, "gross_sales_minor": sales }));
    }

    Ok(Json(json!({
        "from_date": from_s,
        "to_date": to_s,
        "max_gross_sales_minor": max_sales,
        "cells": cells,
    })))
}

// =====================================================================
// Tally & Zoho Books CSV Accounting Export (Daily Summary Journals)
// =====================================================================

pub async fn get_accounting_export(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<AnalyticsQuery>,
) -> AppResult<Json<Value>> {
    let (from_s, to_s, start, end) = parse_ist_date_range(q.from.as_deref(), q.to.as_deref(), Utc::now())?;
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;

    let sales_rows: Vec<(String, i64, i64, i64, i64, i64, i64, i64, i64)> = sqlx::query_as(
        r#"
        SELECT
          to_char(i.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day_ist,
          COALESCE(SUM(i.subtotal_minor), 0)::bigint,
          COALESCE(SUM(i.discount_minor), 0)::bigint,
          COALESCE(SUM(i.charges_minor), 0)::bigint,
          COALESCE(SUM(COALESCE((
            SELECT SUM(CASE WHEN (elem->>'amount_minor') ~ '^-?[0-9]+$' THEN (elem->>'amount_minor')::bigint ELSE 0 END)
            FROM jsonb_array_elements(i.charges_breakdown) AS elem
            WHERE COALESCE((elem->>'waived')::boolean, false) = false
              AND COALESCE((elem->>'is_taxable')::boolean, false) = true
          ), 0)), 0)::bigint,
          COALESCE(SUM(COALESCE((
            SELECT SUM(CASE WHEN (elem->>'amount_minor') ~ '^-?[0-9]+$' THEN (elem->>'amount_minor')::bigint ELSE 0 END)
            FROM jsonb_array_elements(i.charges_breakdown) AS elem
            WHERE COALESCE((elem->>'waived')::boolean, false) = false
              AND COALESCE((elem->>'is_taxable')::boolean, false) = false
          ), 0)), 0)::bigint,
          COALESCE(SUM(i.tax_minor), 0)::bigint,
          COALESCE(SUM(i.round_off_minor), 0)::bigint,
          COALESCE(SUM(i.grand_total_minor), 0)::bigint
        FROM invoices i
        WHERE i.outlet_id = $1 AND i.status <> 'CANCELLED' AND i.invoice_type <> 'CREDIT_NOTE'
          AND i.created_at >= $2 AND i.created_at < $3
        GROUP BY day_ist
        ORDER BY day_ist ASC
        "#,
    )
    .bind(outlet_id).bind(start).bind(end).fetch_all(&mut *tx).await?;

    let credit_note_rows: Vec<(String, i64, i64, i64, i64)> = sqlx::query_as(
        r#"
        SELECT
          to_char(i.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day_ist,
          COALESCE(SUM(i.subtotal_minor), 0)::bigint,
          COALESCE(SUM(i.tax_minor), 0)::bigint,
          COALESCE(SUM(i.round_off_minor), 0)::bigint,
          COALESCE(SUM(i.grand_total_minor), 0)::bigint
        FROM invoices i
        WHERE i.outlet_id = $1 AND i.status <> 'CANCELLED' AND i.invoice_type = 'CREDIT_NOTE'
          AND i.created_at >= $2 AND i.created_at < $3
        GROUP BY day_ist
        ORDER BY day_ist ASC
        "#,
    )
    .bind(outlet_id).bind(start).bind(end).fetch_all(&mut *tx).await?;

    let purchase_rows: Vec<(String, String, i64, i64, i64)> = sqlx::query_as(
        r#"
        SELECT to_char(g.received_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD'),
               COALESCE(s.name, 'Direct Market Purchase'), g.subtotal_minor, g.tax_minor, g.total_minor
        FROM goods_receipt_notes g
        LEFT JOIN suppliers s ON s.id = g.supplier_id
        WHERE g.outlet_id = $1 AND g.received_at >= $2 AND g.received_at < $3
        ORDER BY g.received_at ASC
        "#,
    )
    .bind(outlet_id).bind(start).bind(end).fetch_all(&mut *tx).await?;
    tx.commit().await?;

    let mut journal_rows = Vec::new();
    for (day, subtotal, discount, charges, taxable_charges, non_taxable_charges, tax, round_off, grand) in sales_rows {
        let cgst = tax / 2;
        let sgst = tax - cgst;
        journal_rows.push(json!({
            "date": day,
            "voucher_type": "Sales",
            "ledger_name": "Restaurant Sales",
            "subtotal_minor": subtotal,
            "discount_minor": discount,
            "charges_minor": charges,
            "taxable_charges_minor": taxable_charges,
            "non_taxable_charges_minor": non_taxable_charges,
            "cgst_minor": cgst,
            "sgst_minor": sgst,
            "round_off_minor": round_off,
            "total_minor": grand,
        }));
    }
    for (day, subtotal, tax, round_off, grand) in credit_note_rows {
        let cgst = tax / 2;
        let sgst = tax - cgst;
        journal_rows.push(json!({
            "date": day,
            "voucher_type": "Credit Note",
            "ledger_name": "Sales Returns",
            "subtotal_minor": -subtotal,
            "discount_minor": 0,
            "charges_minor": 0,
            "taxable_charges_minor": 0,
            "non_taxable_charges_minor": 0,
            "cgst_minor": -cgst,
            "sgst_minor": -sgst,
            "round_off_minor": -round_off,
            "total_minor": -grand,
        }));
    }
    for (day, supplier, subtotal, tax, total) in purchase_rows {
        journal_rows.push(json!({
            "date": day,
            "voucher_type": "Purchase",
            "ledger_name": supplier,
            "subtotal_minor": subtotal,
            "discount_minor": 0,
            "charges_minor": 0,
            "taxable_charges_minor": 0,
            "non_taxable_charges_minor": 0,
            "cgst_minor": tax / 2,
            "sgst_minor": tax - (tax / 2),
            "round_off_minor": 0,
            "total_minor": total,
        }));
    }

    Ok(Json(json!({
        "from_date": from_s,
        "to_date": to_s,
        "rows": journal_rows,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_hsn_sac_with_996331_fallback_and_flags_packaged() {
        assert_eq!(
            resolve_hsn_sac(Some("2106"), Some("PACKAGED"), "996331"),
            ("EXPLICIT".into(), "2106".into(), false)
        );
        assert_eq!(
            resolve_hsn_sac(None, Some("PREPARED"), "996331"),
            ("FALLBACK_996331".into(), "996331".into(), true)
        );
        assert_eq!(
            resolve_hsn_sac(None, Some("PACKAGED"), "996331"),
            ("MISSING_PACKAGED".into(), "996331".into(), true)
        );
        assert_eq!(
            resolve_hsn_sac(None, Some("PREPARED"), "996332"),
            ("FALLBACK_996332".into(), "996332".into(), true)
        );
        assert_eq!(csv_escape("A,B\"C"), "\"A,B\"\"C\"");
    }
}
