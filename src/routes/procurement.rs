use axum::extract::{Path, State};
use axum::Json;
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::FromRow;
use uuid::Uuid;

use crate::auth::TenantUser;
use crate::db::begin_tenant_tx;
use crate::domain::india::validate_gstin;
use crate::domain::new_id;
use crate::error::{AppError, AppResult};
use crate::routes::inventory::{bump_inventory_cursor, compute_weighted_avg_cost_milli_paise};
use crate::state::AppState;

#[derive(Debug, Serialize, FromRow)]
pub struct SupplierDto {
    pub id: Uuid,
    pub name: String,
    pub contact_person: String,
    pub phone: String,
    pub email: Option<String>,
    pub gstin: Option<String>,
    pub address: String,
    pub payment_terms_days: i16,
    pub is_active: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct UpsertSupplierReq {
    pub id: Option<Uuid>,
    pub name: String,
    pub contact_person: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub gstin: Option<String>,
    pub address: Option<String>,
    pub payment_terms_days: Option<i16>,
}

#[derive(Debug, Deserialize)]
pub struct PoLineInput {
    pub raw_material_id: Uuid,
    pub quantity_thousandths: i64,
    pub unit_cost_minor: i64,
    pub tax_rate_bps: Option<i32>,
}

#[derive(Debug, Deserialize)]
pub struct CreatePoReq {
    pub supplier_id: Uuid,
    pub expected_date: Option<String>,
    pub notes: Option<String>,
    pub items: Vec<PoLineInput>,
}

#[derive(Debug, Deserialize)]
pub struct CreateGrnReq {
    pub po_id: Option<Uuid>,
    pub supplier_id: Uuid,
    pub invoice_ref: Option<String>,
    pub notes: Option<String>,
    pub items: Vec<PoLineInput>,
}

// =====================================================================
// Suppliers
// =====================================================================

pub async fn list_suppliers(
    State(state): State<AppState>,
    user: TenantUser,
) -> AppResult<Json<Vec<SupplierDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows = sqlx::query_as::<_, SupplierDto>(
        "SELECT id, name, contact_person, phone, email::text, gstin, address, payment_terms_days, is_active, created_at FROM suppliers WHERE is_active = TRUE ORDER BY name ASC",
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn upsert_supplier(
    State(state): State<AppState>,
    user: TenantUser,
    Json(req): Json<UpsertSupplierReq>,
) -> AppResult<Json<SupplierDto>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can manage suppliers."));
    }
    let name = req.name.trim();
    if name.is_empty() {
        return Err(AppError::bad_request("INVALID_NAME", "Supplier name is required."));
    }
    let gstin_norm = match req.gstin.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(g) => Some(validate_gstin(g).map_err(|_| AppError::bad_request("INVALID_GSTIN", "Invalid supplier GSTIN."))?.0),
        None => None,
    };
    let id = req.id.unwrap_or_else(new_id);
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let row = sqlx::query_as::<_, SupplierDto>(
        r#"
        INSERT INTO suppliers (id, tenant_id, name, contact_person, phone, email, gstin, address, payment_terms_days)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (id) DO UPDATE SET
          name               = EXCLUDED.name,
          contact_person     = EXCLUDED.contact_person,
          phone              = EXCLUDED.phone,
          email              = EXCLUDED.email,
          gstin              = EXCLUDED.gstin,
          address            = EXCLUDED.address,
          payment_terms_days = EXCLUDED.payment_terms_days
        RETURNING id, name, contact_person, phone, email::text, gstin, address, payment_terms_days, is_active, created_at
        "#,
    )
    .bind(id)
    .bind(user.tenant_id)
    .bind(name)
    .bind(req.contact_person.as_deref().unwrap_or(""))
    .bind(req.phone.as_deref().unwrap_or(""))
    .bind(req.email.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(gstin_norm)
    .bind(req.address.as_deref().unwrap_or(""))
    .bind(req.payment_terms_days.unwrap_or(0).clamp(0, 365))
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(row))
}

// =====================================================================
// Purchase Orders
// =====================================================================

pub async fn list_purchase_orders(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, String, Uuid, String, String, Option<NaiveDate>, i64, i64, i64, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT po.id, po.po_number, po.supplier_id, s.name, po.status, po.expected_date,
               po.subtotal_minor, po.tax_minor, po.total_minor, po.notes, po.created_at
        FROM purchase_orders po
        JOIN suppliers s ON s.id = po.supplier_id
        WHERE po.outlet_id = $1
        ORDER BY po.created_at DESC
        LIMIT 100
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0, "po_number": r.1, "supplier_id": r.2, "supplier_name": r.3,
        "status": r.4, "expected_date": r.5, "subtotal_minor": r.6,
        "tax_minor": r.7, "total_minor": r.8, "notes": r.9, "created_at": r.10,
    })).collect()))
}

pub async fn create_purchase_order(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<CreatePoReq>,
) -> AppResult<Json<Value>> {
    if req.items.is_empty() {
        return Err(AppError::bad_request("EMPTY_PO", "Add at least one item to the purchase order."));
    }
    let exp_date = match req.expected_date.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => Some(NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(|_| AppError::bad_request("INVALID_DATE", "Expected YYYY-MM-DD."))?),
        None => None,
    };
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let po_id = new_id();
    let seq: i64 = sqlx::query_scalar("SELECT COUNT(*)::bigint + 1 FROM purchase_orders WHERE outlet_id = $1")
        .bind(outlet_id).fetch_one(&mut *tx).await?;
    let po_number = format!("PO-{seq:05}");

    let mut subtotal = 0i64;
    let mut tax_total = 0i64;
    for ln in &req.items {
        let base = ((ln.quantity_thousandths as i128 * ln.unit_cost_minor as i128 + 500) / 1000) as i64;
        let tax = ((base as i128 * ln.tax_rate_bps.unwrap_or(0) as i128 + 5000) / 10_000) as i64;
        subtotal += base;
        tax_total += tax;
    }

    sqlx::query(
        "INSERT INTO purchase_orders (id, tenant_id, outlet_id, po_number, supplier_id, status, expected_date, subtotal_minor, tax_minor, total_minor, notes, created_by_name) VALUES ($1, $2, $3, $4, $5, 'SENT', $6, $7, $8, $9, $10, $11)",
    )
    .bind(po_id).bind(user.tenant_id).bind(outlet_id).bind(&po_number).bind(req.supplier_id)
    .bind(exp_date).bind(subtotal).bind(tax_total).bind(subtotal + tax_total)
    .bind(req.notes.as_deref().unwrap_or("")).bind(user.role.as_str())
    .execute(&mut *tx).await?;

    for ln in &req.items {
        let base = ((ln.quantity_thousandths as i128 * ln.unit_cost_minor as i128 + 500) / 1000) as i64;
        let bps = ln.tax_rate_bps.unwrap_or(0).clamp(0, 5000);
        let tax = ((base as i128 * bps as i128 + 5000) / 10_000) as i64;
        sqlx::query(
            "INSERT INTO purchase_order_items (tenant_id, outlet_id, po_id, raw_material_id, quantity_thousandths, unit_cost_minor, tax_rate_bps, line_total_minor) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(user.tenant_id).bind(outlet_id).bind(po_id).bind(ln.raw_material_id)
        .bind(ln.quantity_thousandths).bind(ln.unit_cost_minor).bind(bps).bind(base + tax)
        .execute(&mut *tx).await?;
    }

    tx.commit().await?;
    Ok(Json(json!({ "id": po_id, "po_number": po_number, "total_minor": subtotal + tax_total })))
}

// =====================================================================
// GRN / Direct Purchases (Updates Stock + Moving Weighted Average Cost)
// =====================================================================

pub async fn list_grns(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, String, Option<Uuid>, Uuid, String, String, i64, i64, i64, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT g.id, g.grn_number, g.po_id, g.supplier_id, s.name, g.invoice_ref,
               g.subtotal_minor, g.tax_minor, g.total_minor, g.received_by, g.received_at
        FROM goods_receipt_notes g
        JOIN suppliers s ON s.id = g.supplier_id
        WHERE g.outlet_id = $1
        ORDER BY g.received_at DESC
        LIMIT 100
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0, "grn_number": r.1, "po_id": r.2, "supplier_id": r.3, "supplier_name": r.4,
        "invoice_ref": r.5, "subtotal_minor": r.6, "tax_minor": r.7, "total_minor": r.8,
        "received_by": r.9, "received_at": r.10,
    })).collect()))
}

pub async fn create_grn(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<CreateGrnReq>,
) -> AppResult<Json<Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can receive stock."));
    }
    if req.items.is_empty() {
        return Err(AppError::bad_request("EMPTY_GRN", "Add at least one received item."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let grn_id = new_id();
    let seq: i64 = sqlx::query_scalar("SELECT COUNT(*)::bigint + 1 FROM goods_receipt_notes WHERE outlet_id = $1")
        .bind(outlet_id).fetch_one(&mut *tx).await?;
    let grn_number = format!("GRN-{seq:05}");
    let next_ver = bump_inventory_cursor(&mut tx, outlet_id).await?;

    let mut subtotal = 0i64;
    let mut tax_total = 0i64;
    for ln in &req.items {
        let base = ((ln.quantity_thousandths as i128 * ln.unit_cost_minor as i128 + 500) / 1000) as i64;
        let tax = ((base as i128 * ln.tax_rate_bps.unwrap_or(0) as i128 + 5000) / 10_000) as i64;
        subtotal += base;
        tax_total += tax;
    }

    sqlx::query(
        "INSERT INTO goods_receipt_notes (id, tenant_id, outlet_id, grn_number, po_id, supplier_id, invoice_ref, subtotal_minor, tax_minor, total_minor, notes, received_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
    )
    .bind(grn_id).bind(user.tenant_id).bind(outlet_id).bind(&grn_number).bind(req.po_id).bind(req.supplier_id)
    .bind(req.invoice_ref.as_deref().unwrap_or("")).bind(subtotal).bind(tax_total).bind(subtotal + tax_total)
    .bind(req.notes.as_deref().unwrap_or("")).bind(user.role.as_str())
    .execute(&mut *tx).await?;

    for ln in &req.items {
        if ln.quantity_thousandths <= 0 { continue; }
        let base_cost = ((ln.quantity_thousandths as i128 * ln.unit_cost_minor as i128 + 500) / 1000) as i64;
        let bps = ln.tax_rate_bps.unwrap_or(0).clamp(0, 5000);
        let tax = ((base_cost as i128 * bps as i128 + 5000) / 10_000) as i64;

        let (cur_stock, cur_avg, factor_th): (i64, i64, i64) = sqlx::query_as(
            "SELECT current_stock_thousandths, avg_unit_cost_milli_paise, purchase_to_base_factor_th FROM raw_materials WHERE id = $1 AND outlet_id = $2",
        )
        .bind(ln.raw_material_id).bind(outlet_id).fetch_one(&mut *tx).await?;

        // Convert purchased quantity to base unit thousandths.
        let added_base_th = ((ln.quantity_thousandths as i128 * factor_th as i128 + 500) / 1000) as i64;
        let new_avg = compute_weighted_avg_cost_milli_paise(cur_stock, cur_avg, added_base_th, base_cost);

        sqlx::query(
            "UPDATE raw_materials SET current_stock_thousandths = current_stock_thousandths + $2, avg_unit_cost_milli_paise = $3, last_purchase_cost_minor = $4, version = $5 WHERE id = $1",
        )
        .bind(ln.raw_material_id).bind(added_base_th).bind(new_avg).bind(ln.unit_cost_minor).bind(next_ver)
        .execute(&mut *tx).await?;

        sqlx::query(
            "INSERT INTO grn_items (tenant_id, outlet_id, grn_id, raw_material_id, quantity_thousandths, unit_cost_minor, tax_rate_bps, line_total_minor) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(user.tenant_id).bind(outlet_id).bind(grn_id).bind(ln.raw_material_id)
        .bind(ln.quantity_thousandths).bind(ln.unit_cost_minor).bind(bps).bind(base_cost + tax)
        .execute(&mut *tx).await?;

        sqlx::query(
            "INSERT INTO stock_movements (tenant_id, outlet_id, raw_material_id, movement_type, quantity_delta_thousandths, cost_minor, reference_type, reference_id, notes, actor_name) VALUES ($1, $2, $3, 'PURCHASE_GRN', $4, $5, 'GRN', $6, $7, $8)",
        )
        .bind(user.tenant_id).bind(outlet_id).bind(ln.raw_material_id)
        .bind(added_base_th).bind(base_cost).bind(grn_id).bind(&grn_number).bind(user.role.as_str())
        .execute(&mut *tx).await?;
    }

    if let Some(po_id) = req.po_id {
        sqlx::query("UPDATE purchase_orders SET status = 'RECEIVED' WHERE id = $1 AND outlet_id = $2")
            .bind(po_id).bind(outlet_id).execute(&mut *tx).await?;
    }

    tx.commit().await?;
    state.notify_outlet(outlet_id, "INVENTORY_UPDATED");
    Ok(Json(json!({ "id": grn_id, "grn_number": grn_number, "total_minor": subtotal + tax_total })))
}
