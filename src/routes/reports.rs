use axum::extract::{Path, Query, State};
use axum::Json;
use chrono::{DateTime, FixedOffset, NaiveDate, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::auth::TenantUser;
use crate::db::begin_tenant_tx;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct ReportQuery {
    pub from: Option<String>,
    pub to: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct DailySalesPoint {
    pub date: String,
    pub bill_count: i64,
    pub gross_sales_minor: i64,
    pub tax_minor: i64,
}

#[derive(Debug, Serialize, FromRow)]
pub struct ChannelBreakdownRow {
    pub channel_code: String,
    pub order_count: i64,
    pub gross_sales_minor: i64,
}

#[derive(Debug, Serialize)]
pub struct SalesSummaryResponse {
    pub from_date: String,
    pub to_date: String,
    pub bill_count: i64,
    pub cancelled_count: i64,
    pub gross_sales_minor: i64,
    pub net_sales_minor: i64,
    pub tax_total_minor: i64,
    pub discount_total_minor: i64,
    pub charges_total_minor: i64,
    pub avg_bill_minor: i64,
    pub total_variance_minor: i64,
    pub channels: Vec<ChannelBreakdownRow>,
    pub daily: Vec<DailySalesPoint>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct ItemMixRow {
    pub item_name: String,
    pub category_name: String,
    pub dietary_type: String,
    pub quantity_thousandths: i64,
    pub gross_minor: i64,
    pub void_count: i64,
}

#[derive(Debug, Serialize)]
pub struct TaxSlabRow {
    pub label: String,
    pub rate_bps: i64,
    pub taxable_minor: i64,
    pub tax_minor: i64,
}

#[derive(Debug, Serialize)]
pub struct TaxReportResponse {
    pub from_date: String,
    pub to_date: String,
    pub b2c_bill_count: i64,
    pub b2c_total_minor: i64,
    pub b2b_bill_count: i64,
    pub b2b_total_minor: i64,
    pub total_tax_minor: i64,
    pub slabs: Vec<TaxSlabRow>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct TenderBreakdownRow {
    pub tender_type: String,
    pub payment_type: String,
    pub tx_count: i64,
    pub amount_minor: i64,
    pub tip_minor: i64,
}

#[derive(Debug, Serialize, FromRow)]
pub struct CashShiftReportRow {
    pub id: Uuid,
    pub opened_by_name: String,
    pub closed_by_name: Option<String>,
    pub status: String,
    pub opening_cash_minor: i64,
    pub expected_cash_minor: Option<i64>,
    pub counted_cash_minor: Option<i64>,
    pub variance_minor: Option<i64>,
    pub opened_at: DateTime<Utc>,
    pub closed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct ZReportRow {
    pub id: Uuid,
    pub business_date: NaiveDate,
    pub bill_count: i32,
    pub bill_seq_min: Option<String>,
    pub bill_seq_max: Option<String>,
    pub grand_total_sum_minor: i64,
    pub tax_total_minor: i64,
    pub discount_total_minor: i64,
    pub expected_cash_minor: i64,
    pub counted_cash_minor: i64,
    pub variance_minor: i64,
    pub tender_breakdown: serde_json::Value,
    pub closed_by_name: String,
    pub created_at: DateTime<Utc>,
}

/// Parses optional IST calendar date bounds (`YYYY-MM-DD`, inclusive) into UTC timestamps.
/// Defaults to the last 7 IST days ending today.
pub(crate) fn parse_ist_date_range(
    from_raw: Option<&str>,
    to_raw: Option<&str>,
    now_utc: DateTime<Utc>,
) -> AppResult<(String, String, DateTime<Utc>, DateTime<Utc>)> {
    let ist = FixedOffset::east_opt(5 * 3600 + 1800).expect("valid IST offset");
    let today_ist = now_utc.with_timezone(&ist).date_naive();

    let to_date = match to_raw.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => NaiveDate::parse_from_str(s, "%Y-%m-%d")
            .map_err(|_| AppError::bad_request("INVALID_DATE", "Expected 'to' date in YYYY-MM-DD format."))?,
        None => today_ist,
    };
    let from_date = match from_raw.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => NaiveDate::parse_from_str(s, "%Y-%m-%d")
            .map_err(|_| AppError::bad_request("INVALID_DATE", "Expected 'from' date in YYYY-MM-DD format."))?,
        None => to_date - chrono::Duration::days(6),
    };
    if from_date > to_date {
        return Err(AppError::bad_request("INVALID_DATE_RANGE", "'from' date cannot be after 'to' date."));
    }
    if (to_date - from_date).num_days() > 366 {
        return Err(AppError::bad_request("DATE_RANGE_TOO_LARGE", "Maximum report window is 366 days."));
    }

    let start_local = from_date.and_hms_opt(0, 0, 0).expect("valid midnight");
    let end_local = (to_date + chrono::Duration::days(1))
        .and_hms_opt(0, 0, 0)
        .expect("valid next midnight");
    let start_utc = ist.from_local_datetime(&start_local).single().expect("IST has no DST").with_timezone(&Utc);
    let end_utc = ist.from_local_datetime(&end_local).single().expect("IST has no DST").with_timezone(&Utc);

    Ok((from_date.to_string(), to_date.to_string(), start_utc, end_utc))
}

async fn load_sales_summary_tx(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
    from_str: String,
    to_str: String,
    start_utc: DateTime<Utc>,
    end_utc: DateTime<Utc>,
) -> AppResult<SalesSummaryResponse> {
    let totals: (i64, i64, i64, i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
          COUNT(*) FILTER (WHERE status <> 'CANCELLED' AND invoice_type <> 'CREDIT_NOTE')::bigint,
          COUNT(*) FILTER (WHERE status = 'CANCELLED' AND invoice_type <> 'CREDIT_NOTE')::bigint,
          COALESCE(SUM(CASE WHEN invoice_type = 'CREDIT_NOTE' THEN -grand_total_minor ELSE grand_total_minor END) FILTER (WHERE status <> 'CANCELLED'), 0)::bigint,
          COALESCE(SUM(CASE WHEN invoice_type = 'CREDIT_NOTE' THEN -tax_minor ELSE tax_minor END) FILTER (WHERE status <> 'CANCELLED'), 0)::bigint,
          COALESCE(SUM(CASE WHEN invoice_type = 'CREDIT_NOTE' THEN -discount_minor ELSE discount_minor END) FILTER (WHERE status <> 'CANCELLED'), 0)::bigint,
          COALESCE(SUM(CASE WHEN invoice_type = 'CREDIT_NOTE' THEN -charges_minor ELSE charges_minor END) FILTER (WHERE status <> 'CANCELLED'), 0)::bigint
        FROM invoices
        WHERE outlet_id = $1 AND created_at >= $2 AND created_at < $3
        "#,
    )
    .bind(outlet_id)
    .bind(start_utc)
    .bind(end_utc)
    .fetch_one(&mut **tx)
    .await?;

    let variance_total: i64 = sqlx::query_scalar(
        r#"
        SELECT COALESCE(SUM(variance_minor), 0)::bigint
        FROM cash_shifts
        WHERE outlet_id = $1 AND status = 'CLOSED' AND closed_at >= $2 AND closed_at < $3
        "#,
    )
    .bind(outlet_id)
    .bind(start_utc)
    .bind(end_utc)
    .fetch_one(&mut **tx)
    .await?;

    let channels = sqlx::query_as::<_, ChannelBreakdownRow>(
        r#"
        SELECT
          o.order_channel_code AS channel_code,
          COUNT(DISTINCT i.id) FILTER (WHERE i.invoice_type <> 'CREDIT_NOTE')::bigint AS order_count,
          COALESCE(SUM(CASE WHEN i.invoice_type = 'CREDIT_NOTE' THEN -i.grand_total_minor ELSE i.grand_total_minor END), 0)::bigint AS gross_sales_minor
        FROM invoices i
        JOIN orders o ON o.id = i.order_id
        WHERE i.outlet_id = $1
          AND i.status <> 'CANCELLED'
          AND i.created_at >= $2
          AND i.created_at < $3
        GROUP BY o.order_channel_code
        ORDER BY gross_sales_minor DESC
        "#,
    )
    .bind(outlet_id)
    .bind(start_utc)
    .bind(end_utc)
    .fetch_all(&mut **tx)
    .await?;

    let daily_rows: Vec<(String, i64, i64, i64)> = sqlx::query_as(
        r#"
        SELECT
          to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day_ist,
          COUNT(*) FILTER (WHERE invoice_type <> 'CREDIT_NOTE')::bigint,
          COALESCE(SUM(CASE WHEN invoice_type = 'CREDIT_NOTE' THEN -grand_total_minor ELSE grand_total_minor END), 0)::bigint,
          COALESCE(SUM(CASE WHEN invoice_type = 'CREDIT_NOTE' THEN -tax_minor ELSE tax_minor END), 0)::bigint
        FROM invoices
        WHERE outlet_id = $1
          AND status <> 'CANCELLED'
          AND created_at >= $2
          AND created_at < $3
        GROUP BY day_ist
        ORDER BY day_ist ASC
        "#,
    )
    .bind(outlet_id)
    .bind(start_utc)
    .bind(end_utc)
    .fetch_all(&mut **tx)
    .await?;

    let daily = daily_rows
        .into_iter()
        .map(|(date, bill_count, gross_sales_minor, tax_minor)| DailySalesPoint {
            date,
            bill_count,
            gross_sales_minor,
            tax_minor,
        })
        .collect();

    let (bill_count, cancelled_count, gross_sales_minor, tax_total_minor, discount_total_minor, charges_total_minor) = totals;
    let net_sales_minor = (gross_sales_minor - tax_total_minor).max(0);
    let avg_bill_minor = if bill_count > 0 { gross_sales_minor / bill_count } else { 0 };

    Ok(SalesSummaryResponse {
        from_date: from_str,
        to_date: to_str,
        bill_count,
        cancelled_count,
        gross_sales_minor,
        net_sales_minor,
        tax_total_minor,
        discount_total_minor,
        charges_total_minor,
        avg_bill_minor,
        total_variance_minor: variance_total,
        channels,
        daily,
    })
}

pub async fn get_sales_summary(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<ReportQuery>,
) -> AppResult<Json<SalesSummaryResponse>> {
    let (from_s, to_s, start, end) = parse_ist_date_range(q.from.as_deref(), q.to.as_deref(), Utc::now())?;
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let out = load_sales_summary_tx(&mut tx, outlet_id, from_s, to_s, start, end).await?;
    tx.commit().await?;
    Ok(Json(out))
}

pub async fn get_item_mix(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<ReportQuery>,
) -> AppResult<Json<Vec<ItemMixRow>>> {
    let (_, _, start, end) = parse_ist_date_range(q.from.as_deref(), q.to.as_deref(), Utc::now())?;
    let limit = q.limit.unwrap_or(100).clamp(1, 500);
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows = sqlx::query_as::<_, ItemMixRow>(
        r#"
        SELECT
          oi.item_name,
          oi.category_name,
          oi.dietary_type,
          COALESCE(SUM(oi.quantity_thousandths) FILTER (WHERE oi.kitchen_status <> 'VOID' AND NOT oi.is_complimentary), 0)::bigint AS quantity_thousandths,
          COALESCE(SUM((oi.unit_price_minor::numeric * oi.quantity_thousandths::numeric + 500) / 1000) FILTER (WHERE oi.kitchen_status <> 'VOID' AND NOT oi.is_complimentary), 0)::bigint AS gross_minor,
          COUNT(*) FILTER (WHERE oi.kitchen_status = 'VOID')::bigint AS void_count
        FROM order_items oi
        JOIN orders o ON o.id = oi.order_id
        WHERE oi.outlet_id = $1
          AND o.status IN ('BILLED', 'CLOSED')
          AND oi.created_at >= $2
          AND oi.created_at < $3
        GROUP BY oi.item_name, oi.category_name, oi.dietary_type
        ORDER BY gross_minor DESC
        LIMIT $4
        "#,
    )
    .bind(outlet_id)
    .bind(start)
    .bind(end)
    .bind(limit)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn get_tax_report(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<ReportQuery>,
) -> AppResult<Json<TaxReportResponse>> {
    let (from_s, to_s, start, end) = parse_ist_date_range(q.from.as_deref(), q.to.as_deref(), Utc::now())?;
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(String, String, i64, i64, serde_json::Value)> = sqlx::query_as(
        r#"
        SELECT invoice_type, supply_type, grand_total_minor, tax_minor, tax_breakdown
        FROM invoices
        WHERE outlet_id = $1
          AND status <> 'CANCELLED'
          AND created_at >= $2
          AND created_at < $3
        "#,
    )
    .bind(outlet_id)
    .bind(start)
    .bind(end)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    let mut b2c_cnt = 0i64;
    let mut b2c_sum = 0i64;
    let mut b2b_cnt = 0i64;
    let mut b2b_sum = 0i64;
    let mut total_tax = 0i64;
    let mut slabs_map: std::collections::BTreeMap<(String, i64), (i64, i64)> = std::collections::BTreeMap::new();

    for (inv_type, supply, grand, tax, breakdown) in rows {
        let sign: i64 = if inv_type == "CREDIT_NOTE" { -1 } else { 1 };
        if supply == "B2B" {
            if sign > 0 { b2b_cnt += 1; }
            b2b_sum += sign * grand;
        } else {
            if sign > 0 { b2c_cnt += 1; }
            b2c_sum += sign * grand;
        }
        total_tax += sign * tax;
        if let Some(arr) = breakdown.as_array() {
            for entry in arr {
                let label = entry
                    .get("label")
                    .or_else(|| entry.get("name"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("GST")
                    .to_string();
                let rate_bps = entry.get("rate_bps").and_then(|v| v.as_i64()).unwrap_or(0);
                let taxable = entry.get("taxable_minor").and_then(|v| v.as_i64()).unwrap_or(0);
                let amt = entry
                    .get("amount_minor")
                    .or_else(|| entry.get("tax_minor"))
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                let slot = slabs_map.entry((label, rate_bps)).or_insert((0, 0));
                slot.0 += sign * taxable;
                slot.1 += sign * amt;
            }
        }
    }

    let slabs = slabs_map
        .into_iter()
        .map(|((label, rate_bps), (taxable_minor, tax_minor))| TaxSlabRow {
            label,
            rate_bps,
            taxable_minor,
            tax_minor,
        })
        .collect();

    Ok(Json(TaxReportResponse {
        from_date: from_s,
        to_date: to_s,
        b2c_bill_count: b2c_cnt,
        b2c_total_minor: b2c_sum,
        b2b_bill_count: b2b_cnt,
        b2b_total_minor: b2b_sum,
        total_tax_minor: total_tax,
        slabs,
    }))
}

pub async fn get_tender_breakdown(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<ReportQuery>,
) -> AppResult<Json<Vec<TenderBreakdownRow>>> {
    let (_, _, start, end) = parse_ist_date_range(q.from.as_deref(), q.to.as_deref(), Utc::now())?;
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows = sqlx::query_as::<_, TenderBreakdownRow>(
        r#"
        SELECT
          tender_type,
          payment_type,
          COUNT(*)::bigint AS tx_count,
          COALESCE(SUM(amount_minor), 0)::bigint AS amount_minor,
          COALESCE(SUM(p.tip_minor), 0)::bigint AS tip_minor
        FROM payments p
        JOIN invoices i ON i.id = p.invoice_id
        WHERE p.outlet_id = $1 AND i.status <> 'CANCELLED' AND p.created_at >= $2 AND p.created_at < $3
        GROUP BY p.tender_type, p.payment_type
        ORDER BY amount_minor DESC
        "#,
    )
    .bind(outlet_id)
    .bind(start)
    .bind(end)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn get_shifts_report(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<ReportQuery>,
) -> AppResult<Json<Vec<CashShiftReportRow>>> {
    let (_, _, start, end) = parse_ist_date_range(q.from.as_deref(), q.to.as_deref(), Utc::now())?;
    let limit = q.limit.unwrap_or(100).clamp(1, 200);
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows = sqlx::query_as::<_, CashShiftReportRow>(
        r#"
        SELECT
          id, opened_by_name, closed_by_name, status, opening_cash_minor,
          expected_cash_minor, counted_cash_minor, variance_minor, opened_at, closed_at
        FROM cash_shifts
        WHERE outlet_id = $1 AND opened_at >= $2 AND opened_at < $3
        ORDER BY opened_at DESC
        LIMIT $4
        "#,
    )
    .bind(outlet_id)
    .bind(start)
    .bind(end)
    .bind(limit)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn get_z_reports(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<ReportQuery>,
) -> AppResult<Json<Vec<ZReportRow>>> {
    let (_, _, start, end) = parse_ist_date_range(q.from.as_deref(), q.to.as_deref(), Utc::now())?;
    let limit = q.limit.unwrap_or(100).clamp(1, 200);
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows = sqlx::query_as::<_, ZReportRow>(
        r#"
        SELECT
          id, business_date, bill_count, bill_seq_min, bill_seq_max,
          grand_total_sum_minor, tax_total_minor, discount_total_minor,
          expected_cash_minor, counted_cash_minor, variance_minor,
          tender_breakdown, closed_by_name, created_at
        FROM day_end_reports
        WHERE outlet_id = $1 AND created_at >= $2 AND created_at < $3
        ORDER BY created_at DESC
        LIMIT $4
        "#,
    )
    .bind(outlet_id)
    .bind(start)
    .bind(end)
    .bind(limit)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_validates_ist_date_ranges() {
        let now = Utc.with_ymd_and_hms(2026, 12, 26, 12, 0, 0).unwrap();
        let (from, to, start, end) = parse_ist_date_range(None, None, now).unwrap();
        assert_eq!(to, "2026-12-26");
        assert_eq!(from, "2026-12-20");
        assert!((end - start).num_days() == 7);

        assert!(parse_ist_date_range(Some("2026-12-27"), Some("2026-12-26"), now).is_err());
        assert!(parse_ist_date_range(Some("bad-date"), None, now).is_err());
        assert!(parse_ist_date_range(Some("2024-01-01"), Some("2026-12-26"), now).is_err());
    }
}
