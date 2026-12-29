use axum::extract::{Path, State};
use axum::Json;
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::FromRow;
use std::collections::HashMap;
use uuid::Uuid;

use crate::auth::TenantUser;
use crate::db::begin_tenant_tx;
use crate::domain::india::validate_gstin;
use crate::domain::new_id;
use crate::error::{AppError, AppResult};
use crate::routes::inventory::{bump_inventory_cursor, resolve_unit_factor_tx};
use crate::services::inventory_engine::{
    compute_auto_po_deficits, compute_wac_mp, convert_to_base_th, price_variance_bps, ParItemState,
};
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
    pub payment_terms_days: i32,
    pub notes: String,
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
    pub payment_terms_days: Option<i32>,
    pub notes: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct LineInput {
    pub inventory_item_id: Uuid,
    pub unit_code: String,
    pub input_qty_th: i64,
    pub unit_cost_minor: i64,
    pub tax_rate_bps: Option<i32>,
    pub batch_code: Option<String>,
    pub expiry_date: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreatePoReq {
    pub supplier_id: Uuid,
    pub expected_date: Option<String>,
    pub notes: Option<String>,
    pub items: Vec<LineInput>,
}

#[derive(Debug, Deserialize)]
pub struct CreateGrnReq {
    pub po_id: Option<Uuid>,
    pub supplier_id: Option<Uuid>,
    #[serde(default)]
    pub is_direct_purchase: bool,
    pub invoice_ref: Option<String>,
    pub notes: Option<String>,
    pub items: Vec<LineInput>,
}

#[derive(Debug, Deserialize)]
pub struct CreateReturnReq {
    pub grn_id: Option<Uuid>,
    pub supplier_id: Uuid,
    pub reason: String,
    pub items: Vec<LineInput>,
}

#[derive(Debug, Deserialize)]
pub struct CreateSupplierPaymentReq {
    pub supplier_id: Uuid,
    pub grn_id: Option<Uuid>,
    pub amount_minor: i64,
    pub payment_mode: Option<String>,
    pub reference: Option<String>,
    pub notes: Option<String>,
}

// =====================================================================
// Suppliers & AP Summary
// =====================================================================

pub async fn list_suppliers(
    State(state): State<AppState>,
    user: TenantUser,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows = sqlx::query_as::<_, SupplierDto>(
        "SELECT id, name, contact_person, phone, email::text, gstin, address, payment_terms_days, notes, is_active, created_at FROM suppliers WHERE is_active = TRUE ORDER BY name ASC",
    )
    .fetch_all(&mut *tx)
    .await?;
    let billed: HashMap<Uuid, i64> = sqlx::query_as::<_, (Uuid, i64)>(
        "SELECT supplier_id, COALESCE(SUM(total_minor), 0)::bigint FROM goods_receipt_notes WHERE supplier_id IS NOT NULL GROUP BY supplier_id",
    )
    .fetch_all(&mut *tx).await?.into_iter().collect();
    let returned: HashMap<Uuid, i64> = sqlx::query_as::<_, (Uuid, i64)>(
        "SELECT supplier_id, COALESCE(SUM(total_minor), 0)::bigint FROM purchase_returns GROUP BY supplier_id",
    )
    .fetch_all(&mut *tx).await?.into_iter().collect();
    let paid: HashMap<Uuid, i64> = sqlx::query_as::<_, (Uuid, i64)>(
        "SELECT supplier_id, COALESCE(SUM(amount_minor), 0)::bigint FROM supplier_payments GROUP BY supplier_id",
    )
    .fetch_all(&mut *tx).await?.into_iter().collect();
    tx.commit().await?;

    Ok(Json(rows.into_iter().map(|s| {
        let ap = (billed.get(&s.id).copied().unwrap_or(0)
            - returned.get(&s.id).copied().unwrap_or(0)
            - paid.get(&s.id).copied().unwrap_or(0)).max(0);
        json!({
            "id": s.id, "name": s.name, "contact_person": s.contact_person,
            "phone": s.phone, "email": s.email, "gstin": s.gstin,
            "address": s.address, "payment_terms_days": s.payment_terms_days,
            "notes": s.notes, "payable_balance_minor": ap, "created_at": s.created_at,
        })
    }).collect()))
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
        INSERT INTO suppliers (id, tenant_id, name, contact_person, phone, email, gstin, address, payment_terms_days, notes)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT (id) DO UPDATE SET
          name               = EXCLUDED.name,
          contact_person     = EXCLUDED.contact_person,
          phone              = EXCLUDED.phone,
          email              = EXCLUDED.email,
          gstin              = EXCLUDED.gstin,
          address            = EXCLUDED.address,
          payment_terms_days = EXCLUDED.payment_terms_days,
          notes              = EXCLUDED.notes
        RETURNING id, name, contact_person, phone, email::text, gstin, address, payment_terms_days, notes, is_active, created_at
        "#,
    )
    .bind(id).bind(user.tenant_id).bind(name)
    .bind(req.contact_person.as_deref().unwrap_or(""))
    .bind(req.phone.as_deref().unwrap_or(""))
    .bind(req.email.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(gstin_norm)
    .bind(req.address.as_deref().unwrap_or(""))
    .bind(req.payment_terms_days.unwrap_or(0).clamp(0, 365))
    .bind(req.notes.as_deref().unwrap_or(""))
    .fetch_one(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(row))
}

// =====================================================================
// Purchase Orders & Auto-PO Par Deficit Suggestions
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
    .bind(outlet_id).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0, "po_number": r.1, "supplier_id": r.2, "supplier_name": r.3,
        "status": r.4, "expected_date": r.5, "subtotal_minor": r.6,
        "tax_minor": r.7, "total_minor": r.8, "notes": r.9, "created_at": r.10,
    })).collect()))
}

pub async fn suggest_auto_pos(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let items: Vec<(Uuid, String, String, Option<Uuid>, i64, i64, i64)> = sqlx::query_as(
        "SELECT id, name, base_unit_code, preferred_supplier_id, current_stock_th, reorder_level_th, par_level_th FROM inventory_items WHERE outlet_id = $1 AND is_active = TRUE AND par_level_th > 0",
    )
    .bind(outlet_id).fetch_all(&mut *tx).await?;
    let on_order: HashMap<Uuid, i64> = sqlx::query_as::<_, (Uuid, i64)>(
        r#"
        SELECT poi.inventory_item_id, COALESCE(SUM(GREATEST(poi.base_qty_th - poi.received_base_th, 0)), 0)::bigint
        FROM purchase_order_items poi
        JOIN purchase_orders po ON po.id = poi.po_id
        WHERE po.outlet_id = $1 AND po.status IN ('DRAFT', 'SENT', 'PARTIAL')
        GROUP BY poi.inventory_item_id
        "#,
    )
    .bind(outlet_id).fetch_all(&mut *tx).await?.into_iter().collect();
    tx.commit().await?;

    let meta: HashMap<Uuid, (String, String)> = items.iter().map(|i| (i.0, (i.1.clone(), i.2.clone()))).collect();
    let states: Vec<ParItemState> = items.into_iter().map(|i| ParItemState {
        item_id: i.0,
        supplier_id: i.3,
        current_stock_th: i.4,
        on_order_th: on_order.get(&i.0).copied().unwrap_or(0),
        reorder_level_th: i.5,
        par_level_th: i.6,
    }).collect();

    let grouped = compute_auto_po_deficits(&states);
    let suggestions: Vec<Value> = grouped.into_iter().map(|(sup_id, lines)| json!({
        "supplier_id": sup_id,
        "lines": lines.into_iter().map(|(iid, need)| {
            let (name, unit) = meta.get(&iid).cloned().unwrap_or_default();
            json!({ "inventory_item_id": iid, "item_name": name, "base_unit_code": unit, "suggested_base_qty_th": need })
        }).collect::<Vec<_>>(),
    })).collect();
    Ok(Json(json!({ "groups": suggestions })))
}

pub async fn create_purchase_order(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<CreatePoReq>,
) -> AppResult<Json<Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can create purchase orders."));
    }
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
    let mut resolved = Vec::new();
    for ln in &req.items {
        if ln.input_qty_th <= 0 {
            continue;
        }
        let (uc, factor) = resolve_unit_factor_tx(&mut tx, ln.inventory_item_id, &ln.unit_code).await?;
        let base_qty = convert_to_base_th(ln.input_qty_th, factor).max(1);
        let base_amt = ((ln.input_qty_th as i128 * ln.unit_cost_minor as i128 + 500) / 1000) as i64;
        let bps = ln.tax_rate_bps.unwrap_or(0).clamp(0, 5000);
        let tax = ((base_amt as i128 * bps as i128 + 5000) / 10_000) as i64;
        subtotal += base_amt;
        tax_total += tax;
        resolved.push((ln.inventory_item_id, uc, ln.input_qty_th, base_qty, ln.unit_cost_minor, bps, base_amt + tax));
    }
    if resolved.is_empty() {
        return Err(AppError::bad_request("EMPTY_PO", "All items have zero quantity."));
    }

    sqlx::query(
        "INSERT INTO purchase_orders (id, tenant_id, outlet_id, po_number, supplier_id, status, expected_date, subtotal_minor, tax_minor, total_minor, notes, created_by_name) VALUES ($1,$2,$3,$4,$5,'SENT',$6,$7,$8,$9,$10,$11)",
    )
    .bind(po_id).bind(user.tenant_id).bind(outlet_id).bind(&po_number).bind(req.supplier_id)
    .bind(exp_date).bind(subtotal).bind(tax_total).bind(subtotal + tax_total)
    .bind(req.notes.as_deref().unwrap_or("")).bind(user.role.as_str())
    .execute(&mut *tx).await?;

    for (iid, uc, iq, bq, ucost, bps, lt) in resolved {
        sqlx::query(
            "INSERT INTO purchase_order_items (tenant_id, outlet_id, po_id, inventory_item_id, unit_code, input_qty_th, base_qty_th, unit_cost_minor, tax_rate_bps, line_total_minor) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        )
        .bind(user.tenant_id).bind(outlet_id).bind(po_id).bind(iid).bind(&uc).bind(iq).bind(bq).bind(ucost).bind(bps).bind(lt)
        .execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({ "id": po_id, "po_number": po_number, "total_minor": subtotal + tax_total })))
}

// =====================================================================
// GRN & Direct Cash/Mandi Purchase (Unit-Safe + Price-Jump Alerts + Batches)
// =====================================================================

pub async fn list_grns(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, String, Option<Uuid>, Option<Uuid>, Option<String>, bool, String, i64, String, i64, i64, i64, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT g.id, g.grn_number, g.po_id, g.supplier_id, s.name, g.is_direct_purchase,
               g.payment_status, g.paid_minor, g.invoice_ref, g.subtotal_minor, g.tax_minor,
               g.total_minor, g.received_by, g.received_at
        FROM goods_receipt_notes g
        LEFT JOIN suppliers s ON s.id = g.supplier_id
        WHERE g.outlet_id = $1
        ORDER BY g.received_at DESC
        LIMIT 100
        "#,
    )
    .bind(outlet_id).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0, "grn_number": r.1, "po_id": r.2, "supplier_id": r.3,
        "supplier_name": r.4.unwrap_or_else(|| "Direct Market Purchase".into()),
        "is_direct_purchase": r.5, "payment_status": r.6, "paid_minor": r.7,
        "invoice_ref": r.8, "subtotal_minor": r.9, "tax_minor": r.10, "total_minor": r.11,
        "received_by": r.12, "received_at": r.13,
    })).collect()))
}

pub async fn create_grn(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<CreateGrnReq>,
) -> AppResult<Json<Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can post stock receipts."));
    }
    if req.items.is_empty() {
        return Err(AppError::bad_request("EMPTY_GRN", "Add at least one received line."));
    }
    if !req.is_direct_purchase && req.supplier_id.is_none() {
        return Err(AppError::bad_request("MISSING_SUPPLIER", "Select a supplier or mark as Direct Market Purchase."));
    }
    if req.is_direct_purchase && req.po_id.is_some() {
        return Err(AppError::bad_request("INVALID_GRN", "Direct Market Purchase cannot be linked to a Purchase Order."));
    }

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    if let Some(pid) = req.po_id {
        let po_row: Option<(Uuid, String)> = sqlx::query_as(
            "SELECT supplier_id, status FROM purchase_orders WHERE id = $1 AND outlet_id = $2 FOR UPDATE",
        )
        .bind(pid)
        .bind(outlet_id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some((po_sup, po_status)) = po_row else {
            return Err(AppError::not_found("PO_NOT_FOUND", "Purchase order not found for this outlet."));
        };
        if req.supplier_id != Some(po_sup) {
            return Err(AppError::bad_request("SUPPLIER_MISMATCH", "GRN supplier must match the linked Purchase Order."));
        }
        if !matches!(po_status.as_str(), "SENT" | "PARTIAL") {
            return Err(AppError::bad_request("INVALID_PO_STATUS", format!("Cannot receive against a {po_status} purchase order.")));
        }
    }
    let grn_id = new_id();
    let seq: i64 = sqlx::query_scalar("SELECT COUNT(*)::bigint + 1 FROM goods_receipt_notes WHERE outlet_id = $1")
        .bind(outlet_id).fetch_one(&mut *tx).await?;
    let grn_no = format!("GRN-{seq:05}");
    let alert_bps: i32 = sqlx::query_scalar("SELECT price_alert_threshold_bps FROM outlet_settings WHERE outlet_id = $1")
        .bind(outlet_id).fetch_optional(&mut *tx).await?.unwrap_or(1000);

    let mut subtotal = 0i64;
    let mut tax_total = 0i64;
    let mut prepared = Vec::new();
    let mut price_alerts = Vec::new();

    for ln in &req.items {
        if ln.input_qty_th <= 0 {
            continue;
        }
        let (uc, factor) = resolve_unit_factor_tx(&mut tx, ln.inventory_item_id, &ln.unit_code).await?;
        let base_qty = convert_to_base_th(ln.input_qty_th, factor).max(1);
        let line_base = ((ln.input_qty_th as i128 * ln.unit_cost_minor as i128 + 500) / 1000) as i64;
        let bps = ln.tax_rate_bps.unwrap_or(0).clamp(0, 5000);
        let line_tax = ((line_base as i128 * bps as i128 + 5000) / 10_000) as i64;
        let (item_name, cur_stock, cur_mp): (String, i64, i64) = sqlx::query_as(
            "SELECT name, current_stock_th, avg_unit_cost_mp FROM inventory_items WHERE id = $1 AND outlet_id = $2",
        )
        .bind(ln.inventory_item_id).bind(outlet_id).fetch_one(&mut *tx).await?;
        let unit_mp = ((line_base as i128 * 1_000_000) / base_qty as i128).max(0) as i64;
        let pv_bps = price_variance_bps(unit_mp, cur_mp);
        if cur_mp > 0 && pv_bps >= alert_bps {
            price_alerts.push(json!({ "inventory_item_id": ln.inventory_item_id, "item_name": item_name, "variance_bps": pv_bps }));
        }
        let exp_date = match ln.expiry_date.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => Some(NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(|_| AppError::bad_request("INVALID_DATE", "Expiry must be YYYY-MM-DD."))?),
            None => None,
        };
        subtotal += line_base;
        tax_total += line_tax;
        prepared.push((ln.inventory_item_id, uc, ln.input_qty_th, base_qty, ln.unit_cost_minor, bps, line_base, line_base + line_tax, cur_stock, cur_mp, unit_mp, pv_bps, ln.batch_code.clone(), exp_date));
    }

    let pay_status = if req.is_direct_purchase { "PAID" } else { "UNPAID" };
    let paid_minor = if req.is_direct_purchase { subtotal + tax_total } else { 0 };
    sqlx::query(
        "INSERT INTO goods_receipt_notes (id, tenant_id, outlet_id, grn_number, po_id, supplier_id, is_direct_purchase, payment_status, paid_minor, invoice_ref, subtotal_minor, tax_minor, total_minor, notes, received_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)",
    )
    .bind(grn_id).bind(user.tenant_id).bind(outlet_id).bind(&grn_no).bind(req.po_id).bind(req.supplier_id)
    .bind(req.is_direct_purchase).bind(pay_status).bind(paid_minor)
    .bind(req.invoice_ref.as_deref().unwrap_or("")).bind(subtotal).bind(tax_total).bind(subtotal + tax_total)
    .bind(req.notes.as_deref().unwrap_or("")).bind(user.role.as_str())
    .execute(&mut *tx).await?;

    let mv_type = if req.is_direct_purchase { "DIRECT_PURCHASE" } else { "GRN" };
    // Track live (stock_th, avg_mp) in-transaction so duplicate item lines (e.g. multiple expiry batches)
    // compute sequential weighted-average cost instead of overwriting from stale pre-loop values.
    let mut running_cost: HashMap<Uuid, (i64, i64)> = HashMap::new();
    for (iid, uc, iq, bq, ucost, bps, line_base, line_tot, cur_stock, cur_mp, unit_mp, pv_bps, bcode, exp_date) in prepared {
        let (eff_stock, eff_mp) = running_cost.get(&iid).copied().unwrap_or((cur_stock, cur_mp));
        let next_mp = compute_wac_mp(eff_stock, eff_mp, bq, line_base);
        running_cost.insert(iid, (eff_stock + bq, next_mp));
        sqlx::query(
            "INSERT INTO grn_items (tenant_id, outlet_id, grn_id, inventory_item_id, unit_code, input_qty_th, base_qty_th, unit_cost_minor, tax_rate_bps, price_variance_bps, batch_code, expiry_date, line_total_minor) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
        )
        .bind(user.tenant_id).bind(outlet_id).bind(grn_id).bind(iid).bind(&uc).bind(iq).bind(bq)
        .bind(ucost).bind(bps).bind(pv_bps).bind(bcode.as_deref()).bind(exp_date).bind(line_tot)
        .execute(&mut *tx).await?;

        let mut batch_id: Option<Uuid> = None;
        if bcode.as_deref().is_some_and(|s| !s.trim().is_empty()) || exp_date.is_some() {
            let bid = new_id();
            sqlx::query(
                "INSERT INTO stock_batches (id, tenant_id, outlet_id, inventory_item_id, batch_code, expiry_date, received_qty_th, remaining_qty_th, unit_cost_mp, grn_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9)",
            )
            .bind(bid).bind(user.tenant_id).bind(outlet_id).bind(iid)
            .bind(bcode.as_deref().filter(|s| !s.trim().is_empty()).unwrap_or(&grn_no))
            .bind(exp_date).bind(bq).bind(unit_mp).bind(grn_id)
            .execute(&mut *tx).await?;
            batch_id = Some(bid);
        }

        sqlx::query(
            "UPDATE inventory_items SET current_stock_th = current_stock_th + $2, avg_unit_cost_mp = $3, last_purchase_cost_mp = $4, version = version + 1 WHERE id = $1",
        )
        .bind(iid).bind(bq).bind(next_mp).bind(unit_mp).execute(&mut *tx).await?;

        if let Some(sid) = req.supplier_id {
            sqlx::query(
                "INSERT INTO supplier_item_prices (tenant_id, outlet_id, supplier_id, inventory_item_id, unit_code, unit_cost_minor, base_unit_cost_mp) VALUES ($1,$2,$3,$4,$5,$6,$7)",
            )
            .bind(user.tenant_id).bind(outlet_id).bind(sid).bind(iid).bind(&uc).bind(ucost).bind(unit_mp)
            .execute(&mut *tx).await?;
        }

        sqlx::query(
            r#"
            INSERT INTO stock_ledger (
              tenant_id, outlet_id, idempotency_key, inventory_item_id, movement_type,
              unit_code, input_qty_th, base_delta_th, unit_cost_mp, total_cost_minor,
              batch_id, reference_type, reference_id, notes, actor_name
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
            "#,
        )
        .bind(user.tenant_id).bind(outlet_id).bind(format!("grn:{grn_id}:{iid}:{}", new_id()))
        .bind(iid).bind(mv_type).bind(&uc).bind(iq).bind(bq).bind(unit_mp).bind(line_base)
        .bind(batch_id).bind(mv_type).bind(grn_id).bind(&grn_no).bind(user.role.as_str())
        .execute(&mut *tx).await?;

        if let Some(pid) = req.po_id {
            sqlx::query(
                "UPDATE purchase_order_items SET received_base_th = received_base_th + $3 WHERE po_id = $1 AND inventory_item_id = $2",
            )
            .bind(pid).bind(iid).bind(bq).execute(&mut *tx).await?;
        }
    }

    if let Some(pid) = req.po_id {
        sqlx::query(
            "UPDATE purchase_orders SET status = CASE WHEN (SELECT BOOL_AND(received_base_th >= base_qty_th) FROM purchase_order_items WHERE po_id = $1) THEN 'RECEIVED' ELSE 'PARTIAL' END WHERE id = $1",
        )
        .bind(pid).execute(&mut *tx).await?;
    }

    bump_inventory_cursor(&mut tx, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "INVENTORY_UPDATED");
    Ok(Json(json!({ "id": grn_id, "grn_number": grn_no, "total_minor": subtotal + tax_total, "price_alerts": price_alerts })))
}

// =====================================================================
// Purchase Returns (Debit Notes) & Supplier Payments (AP)
// =====================================================================

pub async fn list_purchase_returns(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, String, Option<Uuid>, Uuid, String, i64, String, DateTime<Utc>)> = sqlx::query_as(
        "SELECT r.id, r.return_number, r.grn_id, r.supplier_id, s.name, r.total_minor, r.reason, r.created_at FROM purchase_returns r JOIN suppliers s ON s.id = r.supplier_id WHERE r.outlet_id = $1 ORDER BY r.created_at DESC LIMIT 100",
    )
    .bind(outlet_id).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0, "return_number": r.1, "grn_id": r.2, "supplier_id": r.3,
        "supplier_name": r.4, "total_minor": r.5, "reason": r.6, "created_at": r.7,
    })).collect()))
}

pub async fn create_purchase_return(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<CreateReturnReq>,
) -> AppResult<Json<Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can issue purchase returns."));
    }
    if req.items.is_empty() || req.reason.trim().len() < 2 {
        return Err(AppError::bad_request("INVALID_RETURN", "Provide items and a return reason."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rid = new_id();
    let seq: i64 = sqlx::query_scalar("SELECT COUNT(*)::bigint + 1 FROM purchase_returns WHERE outlet_id = $1")
        .bind(outlet_id).fetch_one(&mut *tx).await?;
    let rno = format!("PRN-{seq:05}");
    let mut total = 0i64;
    let mut prepared = Vec::new();
    for ln in &req.items {
        if ln.input_qty_th <= 0 { continue; }
        let (uc, factor) = resolve_unit_factor_tx(&mut tx, ln.inventory_item_id, &ln.unit_code).await?;
        let base_qty = convert_to_base_th(ln.input_qty_th, factor).max(1);
        let lt = ((ln.input_qty_th as i128 * ln.unit_cost_minor as i128 + 500) / 1000) as i64;
        total += lt;
        prepared.push((ln.inventory_item_id, uc, ln.input_qty_th, base_qty, ln.unit_cost_minor, lt));
    }
    sqlx::query(
        "INSERT INTO purchase_returns (id, tenant_id, outlet_id, return_number, grn_id, supplier_id, total_minor, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    )
    .bind(rid).bind(user.tenant_id).bind(outlet_id).bind(&rno).bind(req.grn_id).bind(req.supplier_id)
    .bind(total).bind(req.reason.trim()).bind(user.role.as_str())
    .execute(&mut *tx).await?;

    for (iid, uc, iq, bq, ucost, lt) in prepared {
        sqlx::query(
            "INSERT INTO purchase_return_items (tenant_id, outlet_id, return_id, inventory_item_id, unit_code, input_qty_th, base_qty_th, unit_cost_minor, line_total_minor) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        )
        .bind(user.tenant_id).bind(outlet_id).bind(rid).bind(iid).bind(&uc).bind(iq).bind(bq).bind(ucost).bind(lt)
        .execute(&mut *tx).await?;
        let avg_mp: i64 = sqlx::query_scalar(
            "UPDATE inventory_items SET current_stock_th = current_stock_th - $2, version = version + 1 WHERE id = $1 AND outlet_id = $3 RETURNING avg_unit_cost_mp",
        )
        .bind(iid).bind(bq).bind(outlet_id).fetch_one(&mut *tx).await?;
        sqlx::query(
            r#"
            INSERT INTO stock_ledger (
              tenant_id, outlet_id, idempotency_key, inventory_item_id, movement_type,
              unit_code, input_qty_th, base_delta_th, unit_cost_mp, total_cost_minor,
              reference_type, reference_id, notes, actor_name
            ) VALUES ($1,$2,$3,$4,'PURCHASE_RETURN',$5,$6,$7,$8,$9,'PURCHASE_RETURN',$10,$11,$12)
            "#,
        )
        .bind(user.tenant_id).bind(outlet_id).bind(format!("prn:{rid}:{iid}"))
        .bind(iid).bind(&uc).bind(-iq).bind(-bq).bind(avg_mp).bind(lt)
        .bind(rid).bind(&rno).bind(user.role.as_str()).execute(&mut *tx).await?;
    }
    bump_inventory_cursor(&mut tx, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "INVENTORY_UPDATED");
    Ok(Json(json!({ "id": rid, "return_number": rno, "total_minor": total })))
}

pub async fn list_supplier_payments(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, Uuid, String, Option<Uuid>, i64, String, String, String, DateTime<Utc>)> = sqlx::query_as(
        "SELECT p.id, p.supplier_id, s.name, p.grn_id, p.amount_minor, p.payment_mode, p.reference, p.paid_by, p.paid_at FROM supplier_payments p JOIN suppliers s ON s.id = p.supplier_id WHERE p.outlet_id = $1 ORDER BY p.paid_at DESC LIMIT 100",
    )
    .bind(outlet_id).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0, "supplier_id": r.1, "supplier_name": r.2, "grn_id": r.3,
        "amount_minor": r.4, "payment_mode": r.5, "reference": r.6, "paid_by": r.7, "paid_at": r.8,
    })).collect()))
}

pub async fn create_supplier_payment(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<CreateSupplierPaymentReq>,
) -> AppResult<Json<Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can record supplier payments."));
    }
    if req.amount_minor <= 0 {
        return Err(AppError::bad_request("INVALID_AMOUNT", "Payment amount must be positive."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let pid = new_id();
    sqlx::query(
        "INSERT INTO supplier_payments (id, tenant_id, outlet_id, supplier_id, grn_id, amount_minor, payment_mode, reference, notes, paid_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
    )
    .bind(pid).bind(user.tenant_id).bind(outlet_id).bind(req.supplier_id).bind(req.grn_id)
    .bind(req.amount_minor).bind(req.payment_mode.as_deref().unwrap_or("BANK"))
    .bind(req.reference.as_deref().unwrap_or("")).bind(req.notes.as_deref().unwrap_or(""))
    .bind(user.role.as_str())
    .execute(&mut *tx).await?;

    if let Some(gid) = req.grn_id {
        sqlx::query(
            "UPDATE goods_receipt_notes SET paid_minor = LEAST(total_minor, paid_minor + $2), payment_status = CASE WHEN paid_minor + $2 >= total_minor THEN 'PAID' ELSE 'PARTIAL' END WHERE id = $1 AND outlet_id = $3",
        )
        .bind(gid).bind(req.amount_minor).bind(outlet_id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({ "id": pid, "amount_minor": req.amount_minor })))
}

// =====================================================================
// Central Kitchen Indents & Inter-Outlet Stock Transfers
// =====================================================================

#[derive(Debug, Deserialize)]
pub struct IndentLineInput {
    pub inventory_item_id: Uuid,
    pub unit_code: String,
    pub requested_qty_th: i64,
}

#[derive(Debug, Deserialize)]
pub struct CreateIndentReq {
    pub from_outlet_id: Uuid,
    pub notes: Option<String>,
    pub items: Vec<IndentLineInput>,
}

#[derive(Debug, Deserialize)]
pub struct TransferLineInput {
    pub inventory_item_id: Uuid,
    pub unit_code: String,
    pub dispatched_qty_th: i64,
}

#[derive(Debug, Deserialize)]
pub struct CreateTransferReq {
    pub to_outlet_id: Uuid,
    pub indent_id: Option<Uuid>,
    pub notes: Option<String>,
    pub items: Vec<TransferLineInput>,
}

#[derive(Debug, Deserialize)]
pub struct ReceiveLineInput {
    pub inventory_item_id: Uuid,
    pub received_qty_th: i64,
}

#[derive(Debug, Deserialize)]
pub struct ReceiveTransferReq {
    pub items: Vec<ReceiveLineInput>,
}

pub async fn list_indents(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, Uuid, String, Uuid, String, String, String, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT i.id, i.from_outlet_id, fo.trade_name, i.to_outlet_id, t_o.trade_name,
               i.indent_number, i.status, i.notes, i.created_at
        FROM stock_indents i
        JOIN outlets fo ON fo.id = i.from_outlet_id
        JOIN outlets t_o ON t_o.id = i.to_outlet_id
        WHERE i.from_outlet_id = $1 OR i.to_outlet_id = $1
        ORDER BY i.created_at DESC
        LIMIT 100
        "#,
    )
    .bind(outlet_id).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0, "from_outlet_id": r.1, "from_outlet_name": r.2,
        "to_outlet_id": r.3, "to_outlet_name": r.4, "indent_number": r.5,
        "status": r.6, "notes": r.7, "created_at": r.8,
    })).collect()))
}

pub async fn create_indent(
    State(state): State<AppState>,
    user: TenantUser,
    Path(to_outlet_id): Path<Uuid>,
    Json(req): Json<CreateIndentReq>,
) -> AppResult<Json<Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can create stock indents."));
    }
    if req.items.is_empty() {
        return Err(AppError::bad_request("EMPTY_INDENT", "Add at least one item to request."));
    }
    if req.from_outlet_id == to_outlet_id {
        return Err(AppError::bad_request("SAME_OUTLET", "Source and destination outlets must differ."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let from_ok: Option<(Uuid,)> = sqlx::query_as(
        "SELECT id FROM outlets WHERE id = $1 AND tenant_id = $2",
    )
    .bind(req.from_outlet_id)
    .bind(user.tenant_id)
    .fetch_optional(&mut *tx)
    .await?;
    if from_ok.is_none() {
        return Err(AppError::not_found("OUTLET_NOT_FOUND", "Source outlet not found in your business."));
    }
    let id = new_id();
    let seq: i64 = sqlx::query_scalar("SELECT COUNT(*)::bigint + 1 FROM stock_indents WHERE to_outlet_id = $1")
        .bind(to_outlet_id).fetch_one(&mut *tx).await?;
    let no = format!("IND-{seq:05}");
    sqlx::query(
        "INSERT INTO stock_indents (id, tenant_id, from_outlet_id, to_outlet_id, indent_number, status, notes, requested_by) VALUES ($1,$2,$3,$4,$5,'OPEN',$6,$7)",
    )
    .bind(id).bind(user.tenant_id).bind(req.from_outlet_id).bind(to_outlet_id).bind(&no)
    .bind(req.notes.as_deref().unwrap_or("")).bind(user.role.as_str())
    .execute(&mut *tx).await?;
    for ln in &req.items {
        if ln.requested_qty_th <= 0 { continue; }
        sqlx::query(
            "INSERT INTO stock_indent_items (tenant_id, indent_id, inventory_item_id, unit_code, requested_qty_th) VALUES ($1,$2,$3,$4,$5)",
        )
        .bind(user.tenant_id).bind(id).bind(ln.inventory_item_id).bind(ln.unit_code.trim().to_ascii_lowercase()).bind(ln.requested_qty_th)
        .execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({ "id": id, "indent_number": no })))
}

pub async fn list_transfers(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<Value>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows: Vec<(Uuid, Uuid, String, Uuid, String, String, String, i64, String, DateTime<Utc>, Option<DateTime<Utc>>)> = sqlx::query_as(
        r#"
        SELECT t.id, t.from_outlet_id, fo.trade_name, t.to_outlet_id, t_o.trade_name,
               t.transfer_number, t.status, t.total_minor, t.notes, t.dispatched_at, t.received_at
        FROM stock_transfers t
        JOIN outlets fo ON fo.id = t.from_outlet_id
        JOIN outlets t_o ON t_o.id = t.to_outlet_id
        WHERE t.from_outlet_id = $1 OR t.to_outlet_id = $1
        ORDER BY t.dispatched_at DESC
        LIMIT 100
        "#,
    )
    .bind(outlet_id).fetch_all(&mut *tx).await?;
    let items: Vec<(Uuid, Uuid, String, String, i64, Option<i64>)> = sqlx::query_as(
        r#"
        SELECT ti.transfer_id, ti.inventory_item_id, COALESCE(ii.name, 'Item'), ti.unit_code, ti.dispatched_qty_th, ti.received_qty_th
        FROM stock_transfer_items ti
        LEFT JOIN inventory_items ii ON ii.id = ti.inventory_item_id
        JOIN stock_transfers t ON t.id = ti.transfer_id
        WHERE t.from_outlet_id = $1 OR t.to_outlet_id = $1
        "#,
    )
    .bind(outlet_id).fetch_all(&mut *tx).await?;
    tx.commit().await?;

    let mut imap: HashMap<Uuid, Vec<Value>> = HashMap::new();
    for (tid, iid, name, uc, dq, rq) in items {
        imap.entry(tid).or_default().push(json!({
            "inventory_item_id": iid, "item_name": name, "unit_code": uc,
            "dispatched_qty_th": dq, "received_qty_th": rq,
        }));
    }
    Ok(Json(rows.into_iter().map(|r| json!({
        "id": r.0, "from_outlet_id": r.1, "from_outlet_name": r.2,
        "to_outlet_id": r.3, "to_outlet_name": r.4, "transfer_number": r.5,
        "status": r.6, "total_minor": r.7, "notes": r.8,
        "dispatched_at": r.9, "received_at": r.10,
        "items": imap.remove(&r.0).unwrap_or_default(),
    })).collect()))
}

pub async fn dispatch_transfer(
    State(state): State<AppState>,
    user: TenantUser,
    Path(from_outlet_id): Path<Uuid>,
    Json(req): Json<CreateTransferReq>,
) -> AppResult<Json<Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can dispatch transfers."));
    }
    if req.items.is_empty() || req.to_outlet_id == from_outlet_id {
        return Err(AppError::bad_request("INVALID_TRANSFER", "Select items and a different destination outlet."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let dest_ok: Option<(Uuid,)> = sqlx::query_as(
        "SELECT id FROM outlets WHERE id = $1 AND tenant_id = $2",
    )
    .bind(req.to_outlet_id)
    .bind(user.tenant_id)
    .fetch_optional(&mut *tx)
    .await?;
    if dest_ok.is_none() {
        return Err(AppError::not_found("OUTLET_NOT_FOUND", "Destination outlet not found in your business."));
    }
    let tid = new_id();
    let seq: i64 = sqlx::query_scalar("SELECT COUNT(*)::bigint + 1 FROM stock_transfers WHERE from_outlet_id = $1")
        .bind(from_outlet_id).fetch_one(&mut *tx).await?;
    let tno = format!("TRF-{seq:05}");
    let mut total_minor = 0i64;
    let mut lines = Vec::new();
    for ln in &req.items {
        if ln.dispatched_qty_th <= 0 { continue; }
        let (uc, factor) = resolve_unit_factor_tx(&mut tx, ln.inventory_item_id, &ln.unit_code).await?;
        let base_qty = convert_to_base_th(ln.dispatched_qty_th, factor).max(1);
        let avg_mp: i64 = sqlx::query_scalar(
            "UPDATE inventory_items SET current_stock_th = current_stock_th - $2, version = version + 1 WHERE id = $1 AND outlet_id = $3 RETURNING avg_unit_cost_mp",
        )
        .bind(ln.inventory_item_id).bind(base_qty).bind(from_outlet_id).fetch_one(&mut *tx).await?;
        let cost = crate::services::inventory_engine::cost_minor_from_mp(base_qty, avg_mp);
        total_minor += cost;
        lines.push((ln.inventory_item_id, uc, ln.dispatched_qty_th, base_qty, avg_mp, cost));
    }
    sqlx::query(
        "INSERT INTO stock_transfers (id, tenant_id, from_outlet_id, to_outlet_id, indent_id, transfer_number, status, total_minor, notes, dispatched_by) VALUES ($1,$2,$3,$4,$5,$6,'IN_TRANSIT',$7,$8,$9)",
    )
    .bind(tid).bind(user.tenant_id).bind(from_outlet_id).bind(req.to_outlet_id).bind(req.indent_id)
    .bind(&tno).bind(total_minor).bind(req.notes.as_deref().unwrap_or("")).bind(user.role.as_str())
    .execute(&mut *tx).await?;

    for (iid, uc, dq, bq, avg_mp, cost) in lines {
        sqlx::query(
            "INSERT INTO stock_transfer_items (tenant_id, transfer_id, inventory_item_id, unit_code, dispatched_qty_th, unit_cost_mp) VALUES ($1,$2,$3,$4,$5,$6)",
        )
        .bind(user.tenant_id).bind(tid).bind(iid).bind(&uc).bind(dq).bind(avg_mp).execute(&mut *tx).await?;
        sqlx::query(
            "INSERT INTO stock_ledger (tenant_id, outlet_id, idempotency_key, inventory_item_id, movement_type, unit_code, input_qty_th, base_delta_th, unit_cost_mp, total_cost_minor, reference_type, reference_id, notes, actor_name) VALUES ($1,$2,$3,$4,'TRANSFER_OUT',$5,$6,$7,$8,$9,'TRANSFER',$10,$11,$12)",
        )
        .bind(user.tenant_id).bind(from_outlet_id).bind(format!("trf_out:{tid}:{iid}"))
        .bind(iid).bind(&uc).bind(-dq).bind(-bq).bind(avg_mp).bind(cost).bind(tid).bind(&tno).bind(user.role.as_str())
        .execute(&mut *tx).await?;
    }
    if let Some(ind_id) = req.indent_id {
        sqlx::query("UPDATE stock_indents SET status = 'FULFILLED' WHERE id = $1").bind(ind_id).execute(&mut *tx).await?;
    }
    bump_inventory_cursor(&mut tx, from_outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(from_outlet_id, "INVENTORY_UPDATED");
    Ok(Json(json!({ "id": tid, "transfer_number": tno, "status": "IN_TRANSIT", "total_minor": total_minor })))
}

pub async fn receive_transfer(
    State(state): State<AppState>,
    user: TenantUser,
    Path((to_outlet_id, transfer_id)): Path<(Uuid, Uuid)>,
    Json(req): Json<ReceiveTransferReq>,
) -> AppResult<Json<Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can receive transfers."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let (status, tno): (String, String) = sqlx::query_as(
        "SELECT status, transfer_number FROM stock_transfers WHERE id = $1 AND to_outlet_id = $2 FOR UPDATE",
    )
    .bind(transfer_id).bind(to_outlet_id).fetch_optional(&mut *tx).await?
    .ok_or_else(|| AppError::not_found("TRANSFER_NOT_FOUND", "Transfer not found."))?;
    if status != "IN_TRANSIT" {
        return Err(AppError::bad_request("ALREADY_RECEIVED", "Transfer is no longer in transit."));
    }

    for ln in &req.items {
        if ln.received_qty_th < 0 { continue; }
        let ti_row: Option<(String, String, String, i64)> = sqlx::query_as(
            r#"
            SELECT ii.name, ii.base_unit_code, ti.unit_code, ti.unit_cost_mp
            FROM stock_transfer_items ti
            JOIN inventory_items ii ON ii.id = ti.inventory_item_id
            WHERE ti.transfer_id = $1 AND ti.inventory_item_id = $2
            "#,
        )
        .bind(transfer_id).bind(ln.inventory_item_id).fetch_optional(&mut *tx).await?;
        let Some((src_name, base_u, transfer_unit, src_mp)) = ti_row else { continue };
        sqlx::query(
            "UPDATE stock_transfer_items SET received_qty_th = $3 WHERE transfer_id = $1 AND inventory_item_id = $2",
        )
        .bind(transfer_id).bind(ln.inventory_item_id).bind(ln.received_qty_th).execute(&mut *tx).await?;

        if ln.received_qty_th == 0 { continue; }
        let (uc, factor) = resolve_unit_factor_tx(&mut tx, ln.inventory_item_id, &transfer_unit).await?;
        let received_base_th = convert_to_base_th(ln.received_qty_th, factor).max(1);
        // Match destination item by exact case-insensitive name AND matching base_unit_code to prevent 1000x unit mismatch.
        let dest_id: Option<(Uuid, i64, i64)> = sqlx::query_as(
            "SELECT id, current_stock_th, avg_unit_cost_mp FROM inventory_items WHERE outlet_id = $1 AND lower(name) = lower($2) AND lower(base_unit_code) = lower($3) AND is_active = TRUE LIMIT 1 FOR UPDATE",
        )
        .bind(to_outlet_id).bind(&src_name).bind(&base_u).fetch_optional(&mut *tx).await?;
        let cost = crate::services::inventory_engine::cost_minor_from_mp(received_base_th, src_mp);
        let target_id = if let Some((did, cur_s, cur_mp)) = dest_id {
            let next_mp = compute_wac_mp(cur_s, cur_mp, received_base_th, cost);
            sqlx::query("UPDATE inventory_items SET current_stock_th = current_stock_th + $2, avg_unit_cost_mp = $3, version = version + 1 WHERE id = $1")
                .bind(did).bind(received_base_th).bind(next_mp).execute(&mut *tx).await?;
            did
        } else {
            let nid = new_id();
            sqlx::query(
                "INSERT INTO inventory_items (id, tenant_id, outlet_id, name, category, item_class, base_unit_code, current_stock_th, avg_unit_cost_mp) VALUES ($1,$2,$3,$4,'Transferred','RAW',$5,$6,$7)",
            )
            .bind(nid).bind(user.tenant_id).bind(to_outlet_id).bind(&src_name).bind(&base_u).bind(received_base_th).bind(src_mp)
            .execute(&mut *tx).await?;
            nid
        };
        sqlx::query(
            "INSERT INTO stock_ledger (tenant_id, outlet_id, idempotency_key, inventory_item_id, movement_type, unit_code, input_qty_th, base_delta_th, unit_cost_mp, total_cost_minor, reference_type, reference_id, notes, actor_name) VALUES ($1,$2,$3,$4,'TRANSFER_IN',$5,$6,$7,$8,$9,'TRANSFER',$10,$11,$12)",
        )
        .bind(user.tenant_id).bind(to_outlet_id).bind(format!("trf_in:{transfer_id}:{target_id}"))
        .bind(target_id).bind(&uc).bind(ln.received_qty_th).bind(received_base_th).bind(src_mp).bind(cost).bind(transfer_id).bind(&tno).bind(user.role.as_str())
        .execute(&mut *tx).await?;
    }
    sqlx::query("UPDATE stock_transfers SET status = 'RECEIVED', received_by = $2, received_at = now() WHERE id = $1")
        .bind(transfer_id).bind(user.role.as_str()).execute(&mut *tx).await?;
    bump_inventory_cursor(&mut tx, to_outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(to_outlet_id, "INVENTORY_UPDATED");
    Ok(Json(json!({ "id": transfer_id, "status": "RECEIVED" })))
}
