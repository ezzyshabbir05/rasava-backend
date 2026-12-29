use axum::extract::{Path, Query, State};
use axum::Json;
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::auth::TenantUser;
use crate::db::begin_tenant_tx;
use crate::error::AppResult;
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct OpsQuery {
    pub status: Option<String>,
    pub search: Option<String>,
    pub limit: Option<i64>,
}

pub async fn list_orders(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<OpsQuery>,
) -> AppResult<Json<Vec<Value>>> {
    let limit = q.limit.unwrap_or(150).clamp(1, 500);
    let status = q.status.as_deref().map(str::trim).filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("ALL")).map(|s| s.to_ascii_uppercase());
    let search = q.search.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(|s| format!("%{}%", s.to_lowercase()));

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(
        Uuid, String, String, Option<String>, String, String, String,
        i64, i64, String, DateTime<Utc>, DateTime<Utc>, i64, i64,
    )> = sqlx::query_as(
        r#"
        SELECT
          o.id, o.order_number, o.order_channel_code, o.table_code,
          o.guest_name, o.guest_phone, o.status, o.discount_minor, o.charges_minor,
          o.created_by_name, o.created_at, o.updated_at,
          (SELECT COUNT(*)::bigint FROM order_items oi WHERE oi.order_id = o.id AND oi.kitchen_status <> 'VOID'),
          COALESCE((
            SELECT SUM((oi.unit_price_minor::numeric * oi.quantity_thousandths::numeric + 500) / 1000)::bigint
            FROM order_items oi
            WHERE oi.order_id = o.id AND oi.kitchen_status <> 'VOID' AND NOT oi.is_complimentary
          ), 0)::bigint
        FROM orders o
        WHERE o.outlet_id = $1
          AND ($2::text IS NULL OR o.status = $2)
          AND ($3::text IS NULL OR lower(o.order_number) LIKE $3 OR lower(o.guest_name) LIKE $3 OR lower(o.guest_phone) LIKE $3 OR lower(COALESCE(o.table_code, '')) LIKE $3)
        ORDER BY o.updated_at DESC
        LIMIT $4
        "#,
    )
    .bind(outlet_id)
    .bind(status)
    .bind(search)
    .bind(limit)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0,
        "order_number": r.1,
        "order_channel_code": r.2,
        "table_code": r.3,
        "guest_name": r.4,
        "guest_phone": r.5,
        "status": r.6,
        "discount_minor": r.7,
        "charges_minor": r.8,
        "created_by_name": r.9,
        "created_at": r.10,
        "updated_at": r.11,
        "item_count": r.12,
        "subtotal_minor": r.13,
    })).collect()))
}

pub async fn list_kots(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<OpsQuery>,
) -> AppResult<Json<Vec<Value>>> {
    let limit = q.limit.unwrap_or(150).clamp(1, 500);
    let status = q.status.as_deref().map(str::trim).filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("ALL")).map(|s| s.to_ascii_uppercase());

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, Uuid, String, String, String, String, i32, Value, String, DateTime<Utc>, String, Option<String>)> = sqlx::query_as(
        r#"
        SELECT
          k.id, k.order_id, k.kot_number, k.station_code, k.kot_type, k.kitchen_status,
          k.reprint_count, k.items, k.created_by_name, k.created_at, o.order_number, o.table_code
        FROM kitchen_order_tickets k
        JOIN orders o ON o.id = k.order_id
        WHERE k.outlet_id = $1
          AND ($2::text IS NULL OR k.kitchen_status = $2)
        ORDER BY k.created_at DESC
        LIMIT $3
        "#,
    )
    .bind(outlet_id)
    .bind(status)
    .bind(limit)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0,
        "order_id": r.1,
        "kot_number": r.2,
        "station_code": r.3,
        "kot_type": r.4,
        "kitchen_status": r.5,
        "reprint_count": r.6,
        "items": r.7,
        "created_by_name": r.8,
        "created_at": r.9,
        "order_number": r.10,
        "table_code": r.11,
    })).collect()))
}

pub async fn list_invoices(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<OpsQuery>,
) -> AppResult<Json<Vec<Value>>> {
    let limit = q.limit.unwrap_or(200).clamp(1, 500);
    let status = q.status.as_deref().map(str::trim).filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("ALL")).map(|s| s.to_ascii_uppercase());
    let search = q.search.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(|s| format!("%{}%", s.to_lowercase()));

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(
        Uuid, Uuid, String, String, Option<String>, String, String,
        i64, i64, i64, i64, i64, i64, i64, String, String, Option<String>,
        i32, String, DateTime<Utc>,
    )> = sqlx::query_as(
        r#"
        SELECT
          i.id, i.order_id, o.order_number, o.order_channel_code, o.table_code,
          i.invoice_number, i.invoice_type, i.subtotal_minor, i.discount_minor,
          i.charges_minor, i.tax_minor, i.grand_total_minor, i.paid_minor,
          i.refunded_minor, i.status, i.supply_type, i.buyer_gstin, i.reprint_count,
          i.created_by_name, i.created_at
        FROM invoices i
        JOIN orders o ON o.id = i.order_id
        WHERE i.outlet_id = $1
          AND ($2::text IS NULL OR i.status = $2)
          AND ($3::text IS NULL OR lower(i.invoice_number) LIKE $3 OR lower(o.order_number) LIKE $3 OR lower(COALESCE(i.buyer_gstin, '')) LIKE $3 OR lower(COALESCE(o.table_code, '')) LIKE $3)
        ORDER BY i.created_at DESC
        LIMIT $4
        "#,
    )
    .bind(outlet_id)
    .bind(status)
    .bind(search)
    .bind(limit)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0,
        "order_id": r.1,
        "order_number": r.2,
        "order_channel_code": r.3,
        "table_code": r.4,
        "invoice_number": r.5,
        "invoice_type": r.6,
        "subtotal_minor": r.7,
        "discount_minor": r.8,
        "charges_minor": r.9,
        "tax_minor": r.10,
        "grand_total_minor": r.11,
        "paid_minor": r.12,
        "refunded_minor": r.13,
        "status": r.14,
        "supply_type": r.15,
        "buyer_gstin": r.16,
        "reprint_count": r.17,
        "created_by_name": r.18,
        "created_at": r.19,
    })).collect()))
}

pub async fn list_customers(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<OpsQuery>,
) -> AppResult<Json<Vec<Value>>> {
    let limit = q.limit.unwrap_or(200).clamp(1, 500);
    let search = q.search.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(|s| format!("%{}%", s.to_lowercase()));

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, String, String, Option<String>, Option<String>, i64, i64, bool, bool, String, DateTime<Utc>, i64)> = sqlx::query_as(
        r#"
        SELECT
          c.id, c.display_name, c.phone, c.email::text, c.gstin, c.credit_limit_minor,
          c.credit_balance_minor, c.is_credit_allowed, c.is_blocked, c.notes, c.updated_at,
          (SELECT COUNT(*)::bigint FROM orders o WHERE o.customer_id = c.id AND o.outlet_id = c.outlet_id)
        FROM customers c
        WHERE c.outlet_id = $1
          AND ($2::text IS NULL OR lower(c.display_name) LIKE $2 OR lower(c.phone) LIKE $2 OR lower(COALESCE(c.email::text, '')) LIKE $2 OR lower(COALESCE(c.gstin, '')) LIKE $2)
        ORDER BY c.credit_balance_minor DESC, c.display_name ASC
        LIMIT $3
        "#,
    )
    .bind(outlet_id)
    .bind(search)
    .bind(limit)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0,
        "display_name": r.1,
        "phone": r.2,
        "email": r.3,
        "gstin": r.4,
        "credit_limit_minor": r.5,
        "credit_balance_minor": r.6,
        "is_credit_allowed": r.7,
        "is_blocked": r.8,
        "notes": r.9,
        "updated_at": r.10,
        "order_count": r.11,
    })).collect()))
}

pub async fn list_customer_ledger(
    State(state): State<AppState>,
    user: TenantUser,
    Path((outlet_id, customer_id)): Path<(Uuid, Uuid)>,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, String, i64, Option<Uuid>, String, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT id, entry_type, amount_minor, reference_id, notes, created_by_name, created_at
        FROM customer_ledger_entries
        WHERE outlet_id = $1 AND customer_id = $2
        ORDER BY created_at DESC
        LIMIT 200
        "#,
    )
    .bind(outlet_id)
    .bind(customer_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0,
        "entry_type": r.1,
        "amount_minor": r.2,
        "reference_id": r.3,
        "notes": r.4,
        "created_by_name": r.5,
        "created_at": r.6,
    })).collect()))
}

pub async fn list_reservations(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<OpsQuery>,
) -> AppResult<Json<Vec<Value>>> {
    let limit = q.limit.unwrap_or(150).clamp(1, 500);
    let status = q.status.as_deref().map(str::trim).filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("ALL")).map(|s| s.to_ascii_uppercase());

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, String, String, i16, DateTime<Utc>, Option<Uuid>, String, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT id, guest_name, guest_phone, party_size, reserved_for, table_id, status, notes, created_at
        FROM reservations
        WHERE outlet_id = $1
          AND ($2::text IS NULL OR status = $2)
        ORDER BY reserved_for DESC
        LIMIT $3
        "#,
    )
    .bind(outlet_id)
    .bind(status)
    .bind(limit)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0,
        "guest_name": r.1,
        "guest_phone": r.2,
        "party_size": r.3,
        "reserved_for": r.4,
        "table_id": r.5,
        "status": r.6,
        "notes": r.7,
        "created_at": r.8,
    })).collect()))
}

pub async fn list_waitlist(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<OpsQuery>,
) -> AppResult<Json<Vec<Value>>> {
    let limit = q.limit.unwrap_or(150).clamp(1, 500);
    let status = q.status.as_deref().map(str::trim).filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("ALL")).map(|s| s.to_ascii_uppercase());

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, String, String, i16, i16, Option<Uuid>, String, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT id, guest_name, guest_phone, party_size, quoted_wait_minutes, table_id, status, notes, created_at
        FROM waitlist_entries
        WHERE outlet_id = $1
          AND ($2::text IS NULL OR status = $2)
        ORDER BY created_at DESC
        LIMIT $3
        "#,
    )
    .bind(outlet_id)
    .bind(status)
    .bind(limit)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0,
        "guest_name": r.1,
        "guest_phone": r.2,
        "party_size": r.3,
        "quoted_wait_minutes": r.4,
        "table_id": r.5,
        "status": r.6,
        "notes": r.7,
        "created_at": r.8,
    })).collect()))
}

pub async fn list_outlet_audit_logs(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Query(q): Query<OpsQuery>,
) -> AppResult<Json<Vec<Value>>> {
    let limit = q.limit.unwrap_or(200).clamp(1, 500);
    let search = q.search.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(|s| format!("%{}%", s.to_lowercase()));

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, String, String, Option<Uuid>, String, Option<String>, String, Value, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT id, action, entity_type, entity_id, actor_name, approved_by_name, reason, metadata, created_at
        FROM pos_audit_logs
        WHERE outlet_id = $1
          AND ($2::text IS NULL OR lower(action) LIKE $2 OR lower(actor_name) LIKE $2 OR lower(reason) LIKE $2 OR lower(entity_type) LIKE $2)
        ORDER BY created_at DESC
        LIMIT $3
        "#,
    )
    .bind(outlet_id)
    .bind(search)
    .bind(limit)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0,
        "action": r.1,
        "entity_type": r.2,
        "entity_id": r.3,
        "actor_name": r.4,
        "approved_by_name": r.5,
        "reason": r.6,
        "metadata": r.7,
        "created_at": r.8,
    })).collect()))
}
