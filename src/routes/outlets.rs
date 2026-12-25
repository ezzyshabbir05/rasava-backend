use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use crate::domain::india::{normalize_phone, state_name_from_code, validate_fssai, validate_gstin, validate_pan, validate_pincode};
use crate::domain::sync_code::{generate_sync_code, hash_sync_code, mask_sync_code};
use crate::domain::new_id;
use sqlx::FromRow;
use uuid::Uuid;

use crate::auth::{extract_client_ip, AuthUser, TenantUser};
use crate::db::{begin_admin_tx, begin_tenant_tx, record_audit};
use crate::error::{AppError, AppResult};
use crate::licensing::{fetch_outlet_license, LicenseSummary};
use crate::state::AppState;

#[derive(Debug, Serialize)]
pub struct OutletDto {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub outlet_code: String,
    pub trade_name: String,
    pub legal_name: String,
    pub gstin: Option<String>,
    pub gst_state_code: Option<String>,
    pub pan_number: Option<String>,
    pub fssai_number: Option<String>,
    pub address_line1: String,
    pub address_line2: Option<String>,
    pub city: String,
    pub state_name: String,
    pub pincode: String,
    pub phone: String,
    pub email: Option<String>,
    pub timezone: String,
    pub financial_year_start: i16,
    pub day_cutoff_hour: i16,
    pub is_active: bool,
    pub active_devices_count: i64,
    pub license: LicenseSummary,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, FromRow)]
struct OutletRawRow {
    id: Uuid,
    tenant_id: Uuid,
    outlet_code: String,
    trade_name: String,
    legal_name: String,
    gstin: Option<String>,
    gst_state_code: Option<String>,
    pan_number: Option<String>,
    fssai_number: Option<String>,
    address_line1: String,
    address_line2: Option<String>,
    city: String,
    state_name: String,
    pincode: String,
    phone: String,
    email: Option<String>,
    timezone: String,
    financial_year_start: i16,
    day_cutoff_hour: i16,
    is_active: bool,
    active_devices_count: i64,
    created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CreateOutletRequest {
    pub trade_name: String,
    pub legal_name: String,
    pub outlet_code: Option<String>,
    pub gstin: Option<String>,
    pub pan_number: Option<String>,
    pub fssai_number: Option<String>,
    pub address_line1: String,
    pub address_line2: Option<String>,
    pub city: String,
    pub state_name: String,
    pub pincode: String,
    pub phone: String,
    pub email: Option<String>,
    pub day_cutoff_hour: Option<i16>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateOutletRequest {
    pub trade_name: Option<String>,
    pub legal_name: Option<String>,
    pub gstin: Option<String>,
    pub pan_number: Option<String>,
    pub fssai_number: Option<String>,
    pub address_line1: Option<String>,
    pub address_line2: Option<String>,
    pub city: Option<String>,
    pub state_name: Option<String>,
    pub pincode: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub day_cutoff_hour: Option<i16>,
}

#[derive(Debug, Deserialize)]
pub struct CreateSyncCodeRequest {
    pub terminal_name: String,
    pub ttl_minutes: Option<i64>,
    pub replace_existing_master: Option<bool>,
}

#[derive(Debug, Serialize)]
pub struct CreatedSyncCodeResponse {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub code: String, // Returned ONLY ONCE at creation
    pub code_masked: String,
    pub device_code: String, // Server-assigned reference ID (e.g. POS-M-AB12C)
    pub device_name: String, // Server-assigned terminal name
    pub role: String,        // Always MASTER_PC
    pub is_transfer: bool,
    pub replaces_device_id: Option<Uuid>,
    pub qr_payload: String,
    pub expires_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct SyncCodeDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub code_masked: String,
    pub assigned_device_code: String,
    pub assigned_device_name: String,
    pub is_transfer: bool,
    pub replaces_device_id: Option<Uuid>,
    pub status: String,
    pub expires_at: DateTime<Utc>,
    pub used_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct DeviceDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub device_code: String,
    pub device_name: String,
    pub role: String,
    pub status: String,
    pub os_info: Option<String>,
    pub app_version: Option<String>,
    pub last_ip: Option<String>,
    pub last_seen_at: Option<DateTime<Utc>>,
    pub paired_at: DateTime<Utc>,
    pub revoked_at: Option<DateTime<Utc>>,
    pub revoked_reason: Option<String>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct LicenseTransactionDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub plan_code: Option<String>,
    pub plan_name: Option<String>,
    pub action: String,
    pub paid_months: i16,
    pub bonus_months: i16,
    pub extra_days: i32,
    pub base_amount_minor: i64,
    pub discount_minor: i64,
    pub gst_amount_minor: i64,
    pub total_amount_minor: i64,
    pub is_comp: bool,
    pub payment_mode: Option<String>,
    pub payment_reference: Option<String>,
    pub receipt_number: Option<String>,
    pub prev_valid_until: Option<DateTime<Utc>>,
    pub new_valid_until: Option<DateTime<Utc>>,
    pub notes: Option<String>,
    pub is_voided: bool,
    pub void_reason: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CreatePaymentRequest {
    pub plan_code: String,
    pub payment_mode: String,
    pub payment_reference: String,
    pub notes: Option<String>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct PaymentRequestDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub outlet_name: String,
    pub tenant_name: String,
    pub plan_code: String,
    pub plan_name: String,
    pub payment_mode: String,
    pub payment_reference: String,
    pub amount_minor: i64,
    pub notes: Option<String>,
    pub status: String,
    pub rejection_reason: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct ReceiptDto {
    pub id: Uuid,
    pub receipt_number: String,
    pub action: String,
    pub trade_name: String,
    pub legal_name: String,
    pub outlet_code: String,
    pub gstin: Option<String>,
    pub address_line1: String,
    pub city: String,
    pub state_name: String,
    pub pincode: String,
    pub phone: String,
    pub plan_name: Option<String>,
    pub paid_months: i16,
    pub bonus_months: i16,
    pub base_amount_minor: i64,
    pub discount_minor: i64,
    pub gst_amount_minor: i64,
    pub total_amount_minor: i64,
    pub is_comp: bool,
    pub is_voided: bool,
    pub void_reason: Option<String>,
    pub payment_mode: Option<String>,
    pub payment_reference: Option<String>,
    pub prev_valid_until: Option<DateTime<Utc>>,
    pub new_valid_until: Option<DateTime<Utc>>,
    pub notes: Option<String>,
    pub created_at: DateTime<Utc>,
}

pub async fn list_outlets(
    State(state): State<AppState>,
    user: TenantUser,
) -> AppResult<Json<Vec<OutletDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows = sqlx::query_as::<_, OutletRawRow>(
        r#"
        SELECT
          o.id, o.tenant_id, o.outlet_code, o.trade_name, o.legal_name,
          o.gstin::text, o.gst_state_code::text, o.pan_number::text, o.fssai_number::text,
          o.address_line1, o.address_line2, o.city, o.state_name, o.pincode::text,
          o.phone, o.email::text, o.timezone, o.financial_year_start, o.day_cutoff_hour,
          o.is_active, o.created_at,
          (SELECT COUNT(*)::bigint FROM devices d WHERE d.outlet_id = o.id AND d.status = 'ACTIVE') AS active_devices_count
        FROM outlets o
        ORDER BY o.created_at ASC
        "#,
    )
    .fetch_all(&mut *tx)
    .await?;

    let now = Utc::now();
    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let lic = fetch_outlet_license(&mut tx, r.id).await?.into_summary(now);
        out.push(OutletDto {
            id: r.id,
            tenant_id: r.tenant_id,
            outlet_code: r.outlet_code,
            trade_name: r.trade_name,
            legal_name: r.legal_name,
            gstin: r.gstin,
            gst_state_code: r.gst_state_code,
            pan_number: r.pan_number,
            fssai_number: r.fssai_number,
            address_line1: r.address_line1,
            address_line2: r.address_line2,
            city: r.city,
            state_name: r.state_name,
            pincode: r.pincode,
            phone: r.phone,
            email: r.email,
            timezone: r.timezone,
            financial_year_start: r.financial_year_start,
            day_cutoff_hour: r.day_cutoff_hour,
            is_active: r.is_active,
            active_devices_count: r.active_devices_count,
            license: lic,
            created_at: r.created_at,
        });
    }
    tx.commit().await?;
    Ok(Json(out))
}

pub async fn create_outlet(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Json(req): Json<CreateOutletRequest>,
) -> AppResult<(StatusCode, Json<OutletDto>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can add outlets"));
    }
    let phone = normalize_phone(&req.phone)
        .map_err(|e| AppError::bad_request("INVALID_PHONE", e.to_string()))?;
    let pincode = validate_pincode(&req.pincode)
        .map_err(|e| AppError::bad_request("INVALID_PINCODE", e.to_string()))?;
    let (gstin, gst_state_code, resolved_state) = match req.gstin.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let (norm, sc) = validate_gstin(raw)
                .map_err(|e| AppError::bad_request("INVALID_GSTIN", e.to_string()))?;
            let sn = state_name_from_code(&sc)
                .map(str::to_string)
                .unwrap_or_else(|| req.state_name.trim().to_string());
            (Some(norm), Some(sc), sn)
        }
        None => (None, None, req.state_name.trim().to_string()),
    };
    let pan_number = match req.pan_number.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(validate_pan(raw).map_err(|e| AppError::bad_request("INVALID_PAN", e.to_string()))?),
        None => None,
    };
    let fssai_number = match req.fssai_number.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(validate_fssai(raw).map_err(|e| AppError::bad_request("INVALID_FSSAI", e.to_string()))?),
        None => None,
    };

    let outlet_id = new_id();
    let license_id = new_id();
    let raw_code = req
        .outlet_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_uppercase())
        .unwrap_or_else(|| {
            let s = outlet_id.simple().to_string();
            format!("OUT-{}", &s[s.len() - 6..].to_ascii_uppercase())
        });
    let cutoff = req.day_cutoff_hour.unwrap_or(4).clamp(0, 12);
    let ip = extract_client_ip(&headers);

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let created_at: DateTime<Utc> = sqlx::query_scalar(
        r#"
        INSERT INTO outlets
          (id, tenant_id, outlet_code, trade_name, legal_name, gstin, gst_state_code, pan_number, fssai_number,
           address_line1, address_line2, city, state_name, pincode, phone, email, day_cutoff_hour)
        VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
        RETURNING created_at
        "#,
    )
    .bind(outlet_id)
    .bind(user.tenant_id)
    .bind(&raw_code)
    .bind(req.trade_name.trim())
    .bind(req.legal_name.trim())
    .bind(&gstin)
    .bind(&gst_state_code)
    .bind(&pan_number)
    .bind(&fssai_number)
    .bind(req.address_line1.trim())
    .bind(req.address_line2.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.city.trim())
    .bind(&resolved_state)
    .bind(&pincode)
    .bind(&phone)
    .bind(req.email.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(cutoff)
    .fetch_one(&mut *tx)
    .await?;

    // No free trial: starts PENDING_ACTIVATION
    sqlx::query("INSERT INTO outlet_licenses (id, tenant_id, outlet_id, status) VALUES ($1, $2, $3, 'PENDING_ACTIVATION')")
        .bind(license_id)
        .bind(user.tenant_id)
        .bind(outlet_id)
        .execute(&mut *tx)
        .await?;

    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(outlet_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        "OUTLET_CREATE",
        "outlet",
        Some(outlet_id),
        serde_json::json!({ "outlet_code": raw_code, "city": req.city.trim() }),
        ip.as_deref(),
    )
    .await?;

    let lic = fetch_outlet_license(&mut tx, outlet_id).await?.into_summary(Utc::now());
    tx.commit().await?;

    Ok((
        StatusCode::CREATED,
        Json(OutletDto {
            id: outlet_id,
            tenant_id: user.tenant_id,
            outlet_code: raw_code,
            trade_name: req.trade_name.trim().to_string(),
            legal_name: req.legal_name.trim().to_string(),
            gstin,
            gst_state_code,
            pan_number,
            fssai_number,
            address_line1: req.address_line1.trim().to_string(),
            address_line2: req.address_line2.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
            city: req.city.trim().to_string(),
            state_name: resolved_state,
            pincode,
            phone,
            email: req.email.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
            timezone: "Asia/Kolkata".to_string(),
            financial_year_start: 4,
            day_cutoff_hour: cutoff,
            is_active: true,
            active_devices_count: 0,
            license: lic,
            created_at,
        }),
    ))
}

pub async fn update_outlet(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<UpdateOutletRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let exists: Option<(Uuid,)> = sqlx::query_as("SELECT id FROM outlets WHERE id = $1")
        .bind(outlet_id)
        .fetch_optional(&mut *tx)
        .await?;
    if exists.is_none() {
        return Err(AppError::not_found("OUTLET_NOT_FOUND", "Outlet not found"));
    }

    let phone = match req.phone.as_deref() {
        Some(p) => Some(normalize_phone(p).map_err(|e| AppError::bad_request("INVALID_PHONE", e.to_string()))?),
        None => None,
    };
    let pincode = match req.pincode.as_deref() {
        Some(p) => Some(validate_pincode(p).map_err(|e| AppError::bad_request("INVALID_PINCODE", e.to_string()))?),
        None => None,
    };
    let (gstin, gst_state_code) = match req.gstin.as_deref() {
        Some(raw) if !raw.trim().is_empty() => {
            let (norm, sc) = validate_gstin(raw)
                .map_err(|e| AppError::bad_request("INVALID_GSTIN", e.to_string()))?;
            (Some(norm), Some(sc))
        }
        _ => (None, None),
    };
    let pan_number = match req.pan_number.as_deref() {
        Some(raw) if !raw.trim().is_empty() => {
            Some(validate_pan(raw).map_err(|e| AppError::bad_request("INVALID_PAN", e.to_string()))?)
        }
        _ => None,
    };
    let fssai_number = match req.fssai_number.as_deref() {
        Some(raw) if !raw.trim().is_empty() => {
            Some(validate_fssai(raw).map_err(|e| AppError::bad_request("INVALID_FSSAI", e.to_string()))?)
        }
        _ => None,
    };

    sqlx::query(
        r#"
        UPDATE outlets SET
          trade_name      = COALESCE($2, trade_name),
          legal_name      = COALESCE($3, legal_name),
          gstin           = CASE WHEN $4 THEN $5 ELSE gstin END,
          gst_state_code  = CASE WHEN $4 THEN $6 ELSE gst_state_code END,
          pan_number      = CASE WHEN $7 THEN $8 ELSE pan_number END,
          fssai_number    = CASE WHEN $9 THEN $10 ELSE fssai_number END,
          address_line1   = COALESCE($11, address_line1),
          address_line2   = COALESCE($12, address_line2),
          city            = COALESCE($13, city),
          state_name      = COALESCE($14, state_name),
          pincode         = COALESCE($15, pincode),
          phone           = COALESCE($16, phone),
          email           = COALESCE($17, email),
          day_cutoff_hour = COALESCE($18, day_cutoff_hour)
        WHERE id = $1
        "#,
    )
    .bind(outlet_id)
    .bind(req.trade_name.as_deref().map(str::trim))
    .bind(req.legal_name.as_deref().map(str::trim))
    .bind(req.gstin.is_some())
    .bind(gstin)
    .bind(gst_state_code)
    .bind(req.pan_number.is_some())
    .bind(pan_number)
    .bind(req.fssai_number.is_some())
    .bind(fssai_number)
    .bind(req.address_line1.as_deref().map(str::trim))
    .bind(req.address_line2.as_deref().map(str::trim))
    .bind(req.city.as_deref().map(str::trim))
    .bind(req.state_name.as_deref().map(str::trim))
    .bind(pincode)
    .bind(phone)
    .bind(req.email.as_deref().map(str::trim))
    .bind(req.day_cutoff_hour.map(|h| h.clamp(0, 12)))
    .execute(&mut *tx)
    .await?;

    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(outlet_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        "OUTLET_UPDATE",
        "outlet",
        Some(outlet_id),
        serde_json::json!({}),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "OUTLET_UPDATED");

    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn get_outlet_license(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<serde_json::Value>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let summary = fetch_outlet_license(&mut tx, outlet_id).await?.into_summary(Utc::now());
    let history = sqlx::query_as::<_, LicenseTransactionDto>(
        r#"
        SELECT
          lt.id, lt.outlet_id, lp.code AS plan_code, lp.name AS plan_name, lt.action,
          lt.paid_months, lt.bonus_months, lt.extra_days,
          lt.base_amount_minor, lt.discount_minor, lt.gst_amount_minor, lt.total_amount_minor,
          lt.is_comp, lt.payment_mode, lt.payment_reference, lt.receipt_number,
          lt.prev_valid_until, lt.new_valid_until, lt.notes,
          lt.is_voided, lt.void_reason, lt.created_at
        FROM license_transactions lt
        LEFT JOIN license_plans lp ON lp.id = lt.plan_id
        WHERE lt.outlet_id = $1
        ORDER BY lt.created_at DESC
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(Json(serde_json::json!({ "license": summary, "history": history })))
}

pub async fn create_sync_code(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<CreateSyncCodeRequest>,
) -> AppResult<(StatusCode, Json<CreatedSyncCodeResponse>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions to generate sync codes"));
    }

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    // Lock outlet_licenses row to serialize sync-code issuance against concurrent pairing/transfers
    let _lock: (Uuid,) = sqlx::query_as("SELECT id FROM outlet_licenses WHERE outlet_id = $1 FOR UPDATE")
        .bind(outlet_id)
        .fetch_one(&mut *tx)
        .await?;

    let lic = fetch_outlet_license(&mut tx, outlet_id).await?.into_summary(Utc::now());
    if !lic.allows_pos_access {
        return Err(AppError::forbidden(
            "LICENSE_NOT_ACTIVE",
            "An active outlet license is required to generate a Sync Code. Please contact support to activate your outlet.",
        ));
    }

    // Check if this outlet already has an active Master Station
    let active_master: Option<(Uuid, String, String)> = sqlx::query_as(
        "SELECT id, device_code, device_name FROM devices WHERE outlet_id = $1 AND role = 'MASTER_PC' AND status = 'ACTIVE'",
    )
    .bind(outlet_id)
    .fetch_optional(&mut *tx)
    .await?;

    let replace_existing = req.replace_existing_master.unwrap_or(false);
    let (is_transfer, replaces_device_id) = match active_master {
        Some((master_id, master_code, master_name)) => {
            if !replace_existing {
                return Err(AppError::conflict(
                    "MASTER_ALREADY_ACTIVE",
                    format!(
                        "Master Station {master_code} ({master_name}) is already active for this outlet. Use Transfer Master Station to replace it safely without downtime."
                    ),
                ));
            }
            (true, Some(master_id))
        }
        None => (false, None),
    };

    // Expire stale codes and supersede any prior unused ACTIVE code so only 1 live code exists per outlet
    sqlx::query(
        "UPDATE sync_codes SET status = 'EXPIRED' WHERE outlet_id = $1 AND status = 'ACTIVE' AND expires_at <= now()",
    )
    .bind(outlet_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "UPDATE sync_codes SET status = 'REVOKED', revoked_at = now(), revoked_by = $2, revoked_reason = $3 WHERE outlet_id = $1 AND status = 'ACTIVE'",
    )
    .bind(outlet_id)
    .bind(user.user_id)
    .bind(if is_transfer {
        "Superseded by Master Station transfer code"
    } else {
        "Superseded by newer Sync Code"
    })
    .execute(&mut *tx)
    .await?;

    let terminal_name = req.terminal_name.trim().to_string();
    if terminal_name.chars().count() < 2 || terminal_name.chars().count() > 80 {
        return Err(AppError::bad_request(
            "INVALID_TERMINAL_NAME",
            "Terminal name must be between 2 and 80 characters.",
        ));
    }

    let ttl_mins = req.ttl_minutes.unwrap_or(15).clamp(5, 1440);
    let raw_code = generate_sync_code();
    let code_hash = hash_sync_code(&raw_code);
    let masked = mask_sync_code(&raw_code);
    let id = new_id();
    let id_str = id.simple().to_string();
    let assigned_device_code = format!("POS-M-{}", &id_str[id_str.len() - 5..].to_ascii_uppercase());
    let expires_at = Utc::now() + Duration::minutes(ttl_mins);

    sqlx::query(
        r#"
        INSERT INTO sync_codes
          (id, tenant_id, outlet_id, code_hash, code_masked, status, expires_at, created_by,
           assigned_device_code, assigned_device_name, is_transfer, replaces_device_id)
        VALUES
          ($1, $2, $3, $4, $5, 'ACTIVE', $6, $7, $8, $9, $10, $11)
        "#,
    )
    .bind(id)
    .bind(user.tenant_id)
    .bind(outlet_id)
    .bind(&code_hash)
    .bind(&masked)
    .bind(expires_at)
    .bind(user.user_id)
    .bind(&assigned_device_code)
    .bind(&terminal_name)
    .bind(is_transfer)
    .bind(replaces_device_id)
    .execute(&mut *tx)
    .await?;

    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(outlet_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        if is_transfer {
            "SYNC_CODE_TRANSFER_CREATE"
        } else {
            "SYNC_CODE_CREATE"
        },
        "sync_code",
        Some(id),
        serde_json::json!({
            "ttl_minutes": ttl_mins,
            "masked": masked,
            "device_code": assigned_device_code,
            "device_name": terminal_name,
            "is_transfer": is_transfer,
            "replaces_device_id": replaces_device_id,
        }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;

    let qr_payload = serde_json::json!({
        "api": state.config.public_api_url,
        "code": raw_code,
        "outlet_id": outlet_id,
        "device_code": assigned_device_code,
        "device_name": terminal_name,
        "role": "MASTER_PC",
        "transfer": is_transfer,
    })
    .to_string();

    Ok((
        StatusCode::CREATED,
        Json(CreatedSyncCodeResponse {
            id,
            outlet_id,
            code: raw_code,
            code_masked: masked,
            device_code: assigned_device_code,
            device_name: terminal_name,
            role: "MASTER_PC".to_string(),
            is_transfer,
            replaces_device_id,
            qr_payload,
            expires_at,
        }),
    ))
}

pub async fn list_sync_codes(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<SyncCodeDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows = sqlx::query_as::<_, SyncCodeDto>(
        r#"
        SELECT
          id,
          outlet_id,
          code_masked,
          assigned_device_code,
          assigned_device_name,
          is_transfer,
          replaces_device_id,
          CASE
            WHEN status = 'ACTIVE' AND expires_at <= now() THEN 'EXPIRED'
            ELSE status::text
          END AS status,
          expires_at,
          used_at,
          created_at
        FROM sync_codes
        WHERE outlet_id = $1
        ORDER BY created_at DESC
        LIMIT 50
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn revoke_sync_code(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(code_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let updated: Option<(Uuid,)> = sqlx::query_as(
        "UPDATE sync_codes SET status = 'REVOKED', revoked_at = now(), revoked_by = $2, revoked_reason = 'Revoked from Owner Dashboard' WHERE id = $1 AND status = 'ACTIVE' RETURNING outlet_id",
    )
    .bind(code_id)
    .bind(user.user_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((outlet_id,)) = updated else {
        return Err(AppError::not_found("SYNC_CODE_NOT_FOUND", "Active sync code not found"));
    };
    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(outlet_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        "SYNC_CODE_REVOKE",
        "sync_code",
        Some(code_id),
        serde_json::json!({}),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn create_payment_request(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<CreatePaymentRequest>,
) -> AppResult<(StatusCode, Json<PaymentRequestDto>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can submit payment requests"));
    }
    let payment_ref = req.payment_reference.trim().to_ascii_uppercase();
    if payment_ref.len() < 4 || payment_ref.len() > 80 {
        return Err(AppError::bad_request(
            "INVALID_PAYMENT_REF",
            "Enter a valid UTR / transaction reference (4â€“80 characters).",
        ));
    }
    let payment_mode = req.payment_mode.trim().to_ascii_uppercase();
    if !matches!(payment_mode.as_str(), "UPI" | "NEFT" | "IMPS" | "CARD" | "CASH") {
        return Err(AppError::bad_request("INVALID_PAYMENT_MODE", "Choose a valid payment mode."));
    }

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let outlet: (String, String) = sqlx::query_as(
        "SELECT o.trade_name, t.display_name FROM outlets o JOIN tenants t ON t.id = o.tenant_id WHERE o.id = $1",
    )
    .bind(outlet_id)
    .fetch_one(&mut *tx)
    .await?;

    let plan: (Uuid, String, String, i64) = sqlx::query_as(
        "SELECT id, code, name, price_minor FROM license_plans WHERE code = $1 AND is_active = TRUE",
    )
    .bind(req.plan_code.trim().to_ascii_uppercase())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::bad_request("INVALID_PLAN", "Selected plan not found or inactive"))?;

    let existing_ref: Option<(Uuid,)> = sqlx::query_as(
        "SELECT id FROM license_payment_requests WHERE upper(payment_reference) = $1 AND status = 'PENDING'",
    )
    .bind(&payment_ref)
    .fetch_optional(&mut *tx)
    .await?;
    if existing_ref.is_some() {
        return Err(AppError::conflict(
            "DUPLICATE_PAYMENT_REFERENCE",
            "A pending request with this UTR / payment reference already exists.",
        ));
    }

    let id = new_id();
    let notes = req.notes.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let created_at: DateTime<Utc> = sqlx::query_scalar(
        r#"
        INSERT INTO license_payment_requests
          (id, tenant_id, outlet_id, plan_id, requested_by, payment_mode, payment_reference, amount_minor, notes)
        VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING created_at
        "#,
    )
    .bind(id)
    .bind(user.tenant_id)
    .bind(outlet_id)
    .bind(plan.0)
    .bind(user.user_id)
    .bind(&payment_mode)
    .bind(&payment_ref)
    .bind(plan.3)
    .bind(notes)
    .fetch_one(&mut *tx)
    .await?;

    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(outlet_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        "PAYMENT_REQUEST_CREATE",
        "license_payment_request",
        Some(id),
        serde_json::json!({ "plan_code": plan.1, "payment_ref": payment_ref, "amount_minor": plan.3 }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;

    Ok((
        StatusCode::CREATED,
        Json(PaymentRequestDto {
            id,
            outlet_id,
            outlet_name: outlet.0,
            tenant_name: outlet.1,
            plan_code: plan.1,
            plan_name: plan.2,
            payment_mode,
            payment_reference: payment_ref,
            amount_minor: plan.3,
            notes: notes.map(str::to_string),
            status: "PENDING".to_string(),
            rejection_reason: None,
            created_at,
        }),
    ))
}

pub async fn list_payment_requests(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<PaymentRequestDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows = sqlx::query_as::<_, PaymentRequestDto>(
        r#"
        SELECT
          pr.id, pr.outlet_id, o.trade_name AS outlet_name, t.display_name AS tenant_name,
          lp.code AS plan_code, lp.name AS plan_name,
          pr.payment_mode, pr.payment_reference, pr.amount_minor, pr.notes,
          pr.status, pr.rejection_reason, pr.created_at
        FROM license_payment_requests pr
        JOIN outlets o ON o.id = pr.outlet_id
        JOIN tenants t ON t.id = pr.tenant_id
        JOIN license_plans lp ON lp.id = pr.plan_id
        WHERE pr.outlet_id = $1
        ORDER BY pr.created_at DESC
        LIMIT 30
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn get_receipt(
    State(state): State<AppState>,
    user: AuthUser,
    Path(tx_id): Path<Uuid>,
) -> AppResult<Json<ReceiptDto>> {
    let mut tx = if user.role.is_platform_admin() {
        begin_admin_tx(&state.db).await?
    } else {
        let tid = user
            .tenant_id
            .ok_or_else(|| AppError::forbidden("FORBIDDEN", "Tenant context required"))?;
        begin_tenant_tx(&state.db, tid).await?
    };

    let row = sqlx::query_as::<_, ReceiptDto>(
        r#"
        SELECT
          lt.id,
          COALESCE(lt.receipt_number, 'UNNUMBERED') AS receipt_number,
          lt.action,
          o.trade_name,
          o.legal_name,
          o.outlet_code,
          o.gstin::text,
          o.address_line1,
          o.city,
          o.state_name,
          o.pincode::text,
          o.phone,
          lp.name AS plan_name,
          lt.paid_months,
          lt.bonus_months,
          lt.base_amount_minor,
          lt.discount_minor,
          lt.gst_amount_minor,
          lt.total_amount_minor,
          lt.is_comp,
          lt.is_voided,
          lt.void_reason,
          lt.payment_mode,
          lt.payment_reference,
          lt.prev_valid_until,
          lt.new_valid_until,
          lt.notes,
          lt.created_at
        FROM license_transactions lt
        JOIN outlets o ON o.id = lt.outlet_id
        LEFT JOIN license_plans lp ON lp.id = lt.plan_id
        WHERE lt.id = $1
        "#,
    )
    .bind(tx_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("RECEIPT_NOT_FOUND", "Receipt not found"))?;
    tx.commit().await?;
    Ok(Json(row))
}

pub async fn list_devices(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<DeviceDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rows = sqlx::query_as::<_, DeviceDto>(
        r#"
        SELECT
          id, outlet_id, device_code, device_name, role::text AS role, status::text AS status,
          os_info, app_version, last_ip, last_seen_at, paired_at, revoked_at, revoked_reason
        FROM devices
        WHERE outlet_id = $1
        ORDER BY paired_at DESC
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

pub async fn revoke_device(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(device_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let updated: Option<(Uuid,)> = sqlx::query_as(
        "UPDATE devices SET status = 'REVOKED', revoked_at = now(), revoked_reason = 'Revoked from Owner Dashboard' WHERE id = $1 AND status = 'ACTIVE' RETURNING outlet_id",
    )
    .bind(device_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((outlet_id,)) = updated else {
        return Err(AppError::not_found("DEVICE_NOT_FOUND", "Active device not found"));
    };
    sqlx::query(
        "UPDATE sync_codes SET status = 'REVOKED', revoked_at = now(), revoked_by = $2, revoked_reason = 'Target Master Station revoked' WHERE replaces_device_id = $1 AND status = 'ACTIVE'",
    )
    .bind(device_id)
    .bind(user.user_id)
    .execute(&mut *tx)
    .await?;
    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(outlet_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        "DEVICE_REVOKE",
        "device",
        Some(device_id),
        serde_json::json!({}),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "DEVICE_REVOKED");
    Ok(StatusCode::NO_CONTENT)
}

