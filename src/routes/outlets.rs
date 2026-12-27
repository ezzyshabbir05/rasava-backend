use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use uuid::Uuid;

use crate::auth::{extract_client_ip, TenantUser};
use crate::db::{begin_tenant_tx, record_audit};
use crate::domain::india::{
    normalize_phone, state_name_from_code, validate_fssai, validate_gstin, validate_pan,
    validate_pincode,
};
use crate::domain::new_id;
use crate::error::{AppError, AppResult};
use crate::services::licensing::{fetch_outlet_license, LicenseSummary};
use crate::services::outlet_clone::{clone_outlet_config_tx, CloneOutletOptions, CloneOutletSummary};
use crate::services::outlet_defaults::ensure_outlet_defaults;
use crate::services::station_ops::{
    ensure_master_station_tx, fetch_outlet_readiness, OutletReadiness,
};
use crate::state::AppState;

pub(crate) fn normalize_outlet_type(raw: Option<&str>) -> AppResult<&'static str> {
    match raw.unwrap_or("DINE_IN").trim().to_ascii_uppercase().as_str() {
        "DINE_IN" | "FINE_DINE" => Ok("DINE_IN"),
        "QSR" => Ok("QSR"),
        "CAFE" => Ok("CAFE"),
        "CLOUD_KITCHEN" => Ok("CLOUD_KITCHEN"),
        "BAR" => Ok("BAR"),
        "BAKERY" => Ok("BAKERY"),
        "FOOD_COURT" => Ok("FOOD_COURT"),
        other => Err(AppError::bad_request(
            "INVALID_OUTLET_TYPE",
            format!("Unsupported outlet type '{other}'."),
        )),
    }
}

pub(crate) fn normalize_menu_mode(raw: Option<&str>) -> AppResult<&'static str> {
    match raw.unwrap_or("INHERIT_MASTER").trim().to_ascii_uppercase().as_str() {
        "INHERIT_MASTER" | "INHERIT" | "MASTER" => Ok("INHERIT_MASTER"),
        "CUSTOM" => Ok("CUSTOM"),
        other => Err(AppError::bad_request(
            "INVALID_MENU_MODE",
            format!("Unsupported menu mode '{other}'. Use INHERIT_MASTER or CUSTOM."),
        )),
    }
}

#[derive(Debug, Serialize)]
pub struct OutletDto {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub outlet_code: String,
    pub trade_name: String,
    pub legal_name: String,
    pub outlet_type: String,
    pub menu_mode: String,
    pub setup_completed_at: Option<DateTime<Utc>>,
    pub setup_step: i16,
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
    pub master_station_code: String,
    pub master_station_status: String,
    pub license: LicenseSummary,
    pub readiness: OutletReadiness,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, FromRow)]
struct OutletRawRow {
    id: Uuid,
    tenant_id: Uuid,
    outlet_code: String,
    trade_name: String,
    legal_name: String,
    outlet_type: String,
    menu_mode: String,
    setup_completed_at: Option<DateTime<Utc>>,
    setup_step: i16,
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
    master_station_code: String,
    master_station_status: String,
    created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
pub struct CreateOutletRequest {
    pub trade_name: String,
    pub legal_name: String,
    pub outlet_code: Option<String>,
    pub outlet_type: Option<String>,
    pub menu_mode: Option<String>,
    pub clone_from_outlet_id: Option<Uuid>,
    pub clone_options: Option<CloneOutletOptions>,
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
    pub outlet_type: Option<String>,
    pub menu_mode: Option<String>,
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
pub struct CompleteOutletSetupRequest {
    pub outlet_type: Option<String>,
    pub menu_mode: Option<String>,
    pub trade_name: String,
    pub legal_name: Option<String>,
    pub gstin: Option<String>,
    pub fssai_number: Option<String>,
    pub address_line1: String,
    pub city: String,
    pub state_name: String,
    pub pincode: String,
    pub phone: Option<String>,
    pub day_cutoff_hour: Option<i16>,
    // Billing rules
    pub gst_registration_type: Option<String>,
    pub tax_pricing_mode: Option<String>,
    pub round_off_mode: Option<String>,
    pub invoice_number_template: Option<String>,
    pub kot_prefix: Option<String>,
    pub require_manager_approval_for_cancel: Option<bool>,
    pub require_manager_approval_for_reprint: Option<bool>,
    // Optional enabled order channel codes (e.g. ["TAKEAWAY", "DELIVERY"])
    pub enabled_channels: Option<Vec<String>>,
}

#[derive(Debug, Serialize)]
pub struct HoOverviewDto {
    pub total_outlets: i64,
    pub active_licenses: i64,
    pub setup_pending_outlets: i64,
    pub live_master_stations: i64,
    pub total_staff: i64,
    pub master_menu_items: i64,
    pub outlets: Vec<OutletDto>,
}

async fn load_outlet_dtos(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
) -> AppResult<Vec<OutletDto>> {
    let rows = sqlx::query_as::<_, OutletRawRow>(
        r#"
        SELECT
          o.id, o.tenant_id, o.outlet_code, o.trade_name, o.legal_name,
          o.outlet_type::text AS outlet_type,
          o.menu_mode::text AS menu_mode,
          o.setup_completed_at, o.setup_step,
          o.gstin::text, o.gst_state_code::text, o.pan_number::text, o.fssai_number::text,
          o.address_line1, o.address_line2, o.city, o.state_name, o.pincode::text,
          o.phone, o.email::text, o.timezone, o.financial_year_start, o.day_cutoff_hour,
          o.is_active, o.created_at,
          COALESCE(ms.station_code, 'MS-' || o.outlet_code) AS master_station_code,
          COALESCE(ms.status::text, 'UNPAIRED') AS master_station_status
        FROM outlets o
        LEFT JOIN outlet_master_stations ms ON ms.outlet_id = o.id
        ORDER BY o.created_at ASC
        "#,
    )
    .fetch_all(&mut **tx)
    .await?;

    let now = Utc::now();
    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let lic = fetch_outlet_license(tx, r.id).await?.into_summary(now);
        let readiness = fetch_outlet_readiness(tx, r.tenant_id, r.id).await?;
        out.push(OutletDto {
            id: r.id,
            tenant_id: r.tenant_id,
            outlet_code: r.outlet_code,
            trade_name: r.trade_name,
            legal_name: r.legal_name,
            outlet_type: r.outlet_type,
            menu_mode: r.menu_mode,
            setup_completed_at: r.setup_completed_at,
            setup_step: r.setup_step,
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
            master_station_code: r.master_station_code,
            master_station_status: r.master_station_status,
            license: lic,
            readiness,
            created_at: r.created_at,
        });
    }
    Ok(out)
}

pub async fn list_outlets(
    State(state): State<AppState>,
    user: TenantUser,
) -> AppResult<Json<Vec<OutletDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let out = load_outlet_dtos(&mut tx).await?;
    tx.commit().await?;
    Ok(Json(out))
}

pub async fn ho_overview(
    State(state): State<AppState>,
    user: TenantUser,
) -> AppResult<Json<HoOverviewDto>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let outlets = load_outlet_dtos(&mut tx).await?;
    let total_staff: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM staff_profiles WHERE tenant_id = $1 AND is_active = TRUE",
    )
    .bind(user.tenant_id)
    .fetch_one(&mut *tx)
    .await?;
    let master_menu_items: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM menu_items WHERE tenant_id = $1 AND scope_outlet_id IS NULL AND is_active = TRUE",
    )
    .bind(user.tenant_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;

    let active_licenses = outlets.iter().filter(|o| o.license.allows_pos_access).count() as i64;
    let setup_pending_outlets = outlets.iter().filter(|o| o.setup_completed_at.is_none()).count() as i64;
    let live_master_stations = outlets.iter().filter(|o| o.master_station_status == "ACTIVE").count() as i64;

    Ok(Json(HoOverviewDto {
        total_outlets: outlets.len() as i64,
        active_licenses,
        setup_pending_outlets,
        live_master_stations,
        total_staff,
        master_menu_items,
        outlets,
    }))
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
    let outlet_type = normalize_outlet_type(req.outlet_type.as_deref())?;
    let menu_mode = normalize_menu_mode(req.menu_mode.as_deref())?;
    let phone = normalize_phone(&req.phone)
        .map_err(|e| AppError::bad_request("INVALID_PHONE", e.to_string()))?;
    let pincode = validate_pincode(&req.pincode)
        .map_err(|e| AppError::bad_request("INVALID_PINCODE", e.to_string()))?;
    let (gstin, gst_state_code, resolved_state) =
        match req.gstin.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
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
            format!("OUT-{}", s[s.len() - 6..].to_ascii_uppercase())
        });
    let cutoff = req.day_cutoff_hour.unwrap_or(4).clamp(0, 12);
    let ip = extract_client_ip(&headers);

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let created_at: DateTime<Utc> = sqlx::query_scalar(
        r#"
        INSERT INTO outlets
          (id, tenant_id, outlet_code, trade_name, legal_name, outlet_type, menu_mode,
           gstin, gst_state_code, pan_number, fssai_number,
           address_line1, address_line2, city, state_name, pincode, phone, email, day_cutoff_hour)
        VALUES
          ($1, $2, $3, $4, $5, $6::outlet_type, $7::outlet_menu_mode,
           $8, $9, $10, $11,
           $12, $13, $14, $15, $16, $17, $18, $19)
        RETURNING created_at
        "#,
    )
    .bind(outlet_id)
    .bind(user.tenant_id)
    .bind(&raw_code)
    .bind(req.trade_name.trim())
    .bind(req.legal_name.trim())
    .bind(outlet_type)
    .bind(menu_mode)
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

    sqlx::query("INSERT INTO outlet_licenses (id, tenant_id, outlet_id, status) VALUES ($1, $2, $3, 'PENDING_ACTIVATION')")
        .bind(license_id)
        .bind(user.tenant_id)
        .bind(outlet_id)
        .execute(&mut *tx)
        .await?;

    ensure_outlet_defaults(&mut tx, user.tenant_id, outlet_id).await?;
    let (_, master_station_code) = ensure_master_station_tx(&mut tx, user.tenant_id, outlet_id, &raw_code).await?;
    let _ = crate::services::provisioning::ensure_outlet_owner_staff_tx(
        &mut tx,
        user.tenant_id,
        outlet_id,
        req.trade_name.trim(),
        Some(&phone),
        None,
    )
    .await?;

    if let Some(source_id) = req.clone_from_outlet_id {
        let opts = req.clone_options.unwrap_or_default();
        let _ = clone_outlet_config_tx(&mut tx, user.tenant_id, source_id, outlet_id, &opts).await?;
    }

    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(outlet_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        "OUTLET_CREATE",
        "outlet",
        Some(outlet_id),
        serde_json::json!({
            "outlet_code": raw_code,
            "outlet_type": outlet_type,
            "menu_mode": menu_mode,
            "cloned_from": req.clone_from_outlet_id,
        }),
        ip.as_deref(),
    )
    .await?;

    let final_mode: String = sqlx::query_scalar("SELECT menu_mode::text FROM outlets WHERE id = $1")
        .bind(outlet_id)
        .fetch_one(&mut *tx)
        .await?;
    let lic = fetch_outlet_license(&mut tx, outlet_id).await?.into_summary(Utc::now());
    let readiness = fetch_outlet_readiness(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;

    Ok((
        StatusCode::CREATED,
        Json(OutletDto {
            id: outlet_id,
            tenant_id: user.tenant_id,
            outlet_code: raw_code,
            trade_name: req.trade_name.trim().to_string(),
            legal_name: req.legal_name.trim().to_string(),
            outlet_type: outlet_type.to_string(),
            menu_mode: final_mode,
            setup_completed_at: None,
            setup_step: 0,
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
            master_station_code,
            master_station_status: "UNPAIRED".to_string(),
            license: lic,
            readiness,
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
    let existing: Option<(String, Option<String>, Option<DateTime<Utc>>)> = sqlx::query_as(
        "SELECT legal_name, gstin::text, setup_completed_at FROM outlets WHERE id = $1",
    )
    .bind(outlet_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((existing_legal_name, existing_gstin, setup_completed_at)) = existing else {
        return Err(AppError::not_found("OUTLET_NOT_FOUND", "Outlet not found"));
    };

    // Compliance lock applies once initial outlet setup is completed.
    if setup_completed_at.is_some() {
        if let Some(ref next_legal) = req.legal_name
            && !next_legal.trim().is_empty()
            && next_legal.trim() != existing_legal_name.trim()
        {
            return Err(AppError::forbidden(
                "COMPLIANCE_LOCKED",
                "Legal Name changes require verification. Contact Rasava Support to update Legal Name.",
            ));
        }
        if let (Some(curr_gstin), Some(next_gstin)) = (existing_gstin.as_deref(), req.gstin.as_deref())
            && !curr_gstin.trim().is_empty()
            && !next_gstin.trim().eq_ignore_ascii_case(curr_gstin.trim())
        {
            return Err(AppError::forbidden(
                "COMPLIANCE_LOCKED",
                "GSTIN changes require verification. Contact Rasava Support to update an existing GSTIN.",
            ));
        }
    }

    let outlet_type = match req.outlet_type.as_deref() {
        Some(raw) => Some(normalize_outlet_type(Some(raw))?),
        None => None,
    };
    let menu_mode = match req.menu_mode.as_deref() {
        Some(raw) => Some(normalize_menu_mode(Some(raw))?),
        None => None,
    };

    let clean_non_empty = |val: Option<&str>, field: &str| -> AppResult<Option<String>> {
        match val {
            Some(s) => {
                let t = s.trim();
                if t.is_empty() {
                    return Err(AppError::bad_request("INVALID_FIELD", format!("{field} cannot be blank")));
                }
                Ok(Some(t.to_string()))
            }
            None => Ok(None),
        }
    };
    let trade_name = clean_non_empty(req.trade_name.as_deref(), "Trade name")?;
    let legal_name = clean_non_empty(req.legal_name.as_deref(), "Legal name")?;
    let address_line1 = clean_non_empty(req.address_line1.as_deref(), "Address")?;
    let city = clean_non_empty(req.city.as_deref(), "City")?;
    let explicit_state = clean_non_empty(req.state_name.as_deref(), "State")?;

    let phone = match req.phone.as_deref() {
        Some(p) => Some(normalize_phone(p).map_err(|e| AppError::bad_request("INVALID_PHONE", e.to_string()))?),
        None => None,
    };
    let pincode = match req.pincode.as_deref() {
        Some(p) => Some(validate_pincode(p).map_err(|e| AppError::bad_request("INVALID_PINCODE", e.to_string()))?),
        None => None,
    };
    let (gstin, gst_state_code, derived_state) = match req.gstin.as_deref() {
        Some(raw) if !raw.trim().is_empty() => {
            let (norm, sc) = validate_gstin(raw)
                .map_err(|e| AppError::bad_request("INVALID_GSTIN", e.to_string()))?;
            let sn = state_name_from_code(&sc).map(str::to_string);
            (Some(norm), Some(sc), sn)
        }
        _ => (None, None, None),
    };
    let resolved_state = derived_state.or(explicit_state);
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
          outlet_type     = COALESCE($4::outlet_type, outlet_type),
          menu_mode       = COALESCE($5::outlet_menu_mode, menu_mode),
          gstin           = CASE WHEN $6 THEN $7 ELSE gstin END,
          gst_state_code  = CASE WHEN $6 THEN $8 ELSE gst_state_code END,
          pan_number      = CASE WHEN $9 THEN $10 ELSE pan_number END,
          fssai_number    = CASE WHEN $11 THEN $12 ELSE fssai_number END,
          address_line1   = COALESCE($13, address_line1),
          address_line2   = COALESCE($14, address_line2),
          city            = COALESCE($15, city),
          state_name      = COALESCE($16, state_name),
          pincode         = COALESCE($17, pincode),
          phone           = COALESCE($18, phone),
          email           = COALESCE($19, email),
          day_cutoff_hour = COALESCE($20, day_cutoff_hour)
        WHERE id = $1
        "#,
    )
    .bind(outlet_id)
    .bind(trade_name)
    .bind(legal_name)
    .bind(outlet_type)
    .bind(menu_mode)
    .bind(req.gstin.is_some())
    .bind(gstin)
    .bind(gst_state_code)
    .bind(req.pan_number.is_some())
    .bind(pan_number)
    .bind(req.fssai_number.is_some())
    .bind(fssai_number)
    .bind(address_line1)
    .bind(req.address_line2.as_deref().map(str::trim))
    .bind(city)
    .bind(resolved_state)
    .bind(pincode)
    .bind(phone)
    .bind(req.email.as_deref().map(str::trim))
    .bind(req.day_cutoff_hour.map(|h| h.clamp(0, 12)))
    .execute(&mut *tx)
    .await?;

    if menu_mode.is_some() {
        sqlx::query("UPDATE outlet_sync_cursors SET catalog_version = catalog_version + 1 WHERE outlet_id = $1")
            .bind(outlet_id)
            .execute(&mut *tx)
            .await?;
    }

    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(outlet_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        "OUTLET_UPDATE",
        "outlet",
        Some(outlet_id),
        serde_json::json!({ "outlet_type": outlet_type, "menu_mode": menu_mode }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "OUTLET_UPDATED");
    if menu_mode.is_some() {
        state.notify_outlet(outlet_id, "CATALOG_UPDATED");
    }

    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn complete_outlet_setup(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<CompleteOutletSetupRequest>,
) -> AppResult<Json<OutletDto>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can complete outlet setup."));
    }
    if req.trade_name.trim().is_empty() {
        return Err(AppError::bad_request("INVALID_TRADE_NAME", "Outlet trade name is required."));
    }
    let pincode = validate_pincode(&req.pincode)
        .map_err(|e| AppError::bad_request("INVALID_PINCODE", e.to_string()))?;
    let outlet_type = normalize_outlet_type(req.outlet_type.as_deref())?;
    let menu_mode = normalize_menu_mode(req.menu_mode.as_deref())?;
    let (gstin, gst_state_code, resolved_state) =
        match req.gstin.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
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
    let fssai = match req.fssai_number.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(validate_fssai(raw).map_err(|e| AppError::bad_request("INVALID_FSSAI", e.to_string()))?),
        None => None,
    };
    let phone = match req.phone.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(normalize_phone(raw).map_err(|e| AppError::bad_request("INVALID_PHONE", e.to_string()))?),
        None => None,
    };
    let gst_reg_type = match req.gst_registration_type.as_deref().map(|s| s.trim().to_ascii_uppercase()).filter(|s| !s.is_empty()) {
        Some(v) if matches!(v.as_str(), "REGULAR" | "COMPOSITION" | "UNREGISTERED") => Some(v),
        Some(_) => return Err(AppError::bad_request("INVALID_GST_MODE", "Invalid GST registration type.")),
        None => None,
    };
    let tax_mode = match req.tax_pricing_mode.as_deref().map(|s| s.trim().to_ascii_uppercase()).filter(|s| !s.is_empty()) {
        Some(v) if matches!(v.as_str(), "INCLUSIVE" | "EXCLUSIVE") => Some(v),
        Some(_) => return Err(AppError::bad_request("INVALID_TAX_MODE", "Invalid tax pricing mode.")),
        None => None,
    };
    let round_off = match req.round_off_mode.as_deref().map(|s| s.trim().to_ascii_uppercase()).filter(|s| !s.is_empty()) {
        Some(v) if matches!(v.as_str(), "NEAREST_WHOLE" | "NEAREST_HALF" | "NONE") => Some(v),
        Some(_) => return Err(AppError::bad_request("INVALID_ROUND_OFF", "Invalid round-off mode.")),
        None => None,
    };
    let invoice_tpl = match req.invoice_number_template.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(v) if (4..=24).contains(&v.chars().count()) => Some(v.to_string()),
        Some(_) => return Err(AppError::bad_request("INVALID_TEMPLATE", "Invoice number template must be 4–24 characters.")),
        None => None,
    };
    let kot_prefix = req.kot_prefix.as_deref().map(str::trim).filter(|s| !s.is_empty());

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    ensure_outlet_defaults(&mut tx, user.tenant_id, outlet_id).await?;

    let existing_completed: Option<Option<DateTime<Utc>>> = sqlx::query_scalar(
        "SELECT setup_completed_at FROM outlets WHERE id = $1",
    )
    .bind(outlet_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(completed_at) = existing_completed else {
        return Err(AppError::not_found("OUTLET_NOT_FOUND", "Outlet not found"));
    };

    // Only allow writing legal_name / gstin freely while setup is incomplete
    if completed_at.is_none() {
        sqlx::query(
            r#"
            UPDATE outlets SET
              outlet_type        = $2::outlet_type,
              menu_mode          = $3::outlet_menu_mode,
              trade_name         = $4,
              legal_name         = COALESCE($5, legal_name),
              gstin              = COALESCE($6, gstin),
              gst_state_code     = COALESCE($7, gst_state_code),
              fssai_number       = COALESCE($8, fssai_number),
              address_line1      = $9,
              city               = $10,
              state_name         = $11,
              pincode            = $12,
              phone              = COALESCE($13, phone),
              day_cutoff_hour    = COALESCE($14, day_cutoff_hour),
              setup_completed_at = now(),
              setup_step         = 4
            WHERE id = $1
            "#,
        )
        .bind(outlet_id)
        .bind(outlet_type)
        .bind(menu_mode)
        .bind(req.trade_name.trim())
        .bind(req.legal_name.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .bind(gstin.as_deref())
        .bind(gst_state_code.as_deref())
        .bind(fssai.as_deref())
        .bind(req.address_line1.trim())
        .bind(req.city.trim())
        .bind(&resolved_state)
        .bind(&pincode)
        .bind(phone.as_deref())
        .bind(req.day_cutoff_hour.map(|h| h.clamp(0, 12)))
        .execute(&mut *tx)
        .await?;
    } else {
        sqlx::query(
            r#"
            UPDATE outlets SET
              outlet_type     = $2::outlet_type,
              menu_mode       = $3::outlet_menu_mode,
              trade_name      = $4,
              fssai_number    = COALESCE($5, fssai_number),
              address_line1   = $6,
              city            = $7,
              state_name      = $8,
              pincode         = $9,
              phone           = COALESCE($10, phone),
              day_cutoff_hour = COALESCE($11, day_cutoff_hour),
              setup_step      = 4
            WHERE id = $1
            "#,
        )
        .bind(outlet_id)
        .bind(outlet_type)
        .bind(menu_mode)
        .bind(req.trade_name.trim())
        .bind(fssai.as_deref())
        .bind(req.address_line1.trim())
        .bind(req.city.trim())
        .bind(&resolved_state)
        .bind(&pincode)
        .bind(phone.as_deref())
        .bind(req.day_cutoff_hour.map(|h| h.clamp(0, 12)))
        .execute(&mut *tx)
        .await?;
    }

    sqlx::query(
        r#"
        UPDATE outlet_settings SET
          gst_registration_type                = COALESCE($2, gst_registration_type),
          tax_pricing_mode                     = COALESCE($3, tax_pricing_mode),
          round_off_mode                       = COALESCE($4, round_off_mode),
          invoice_number_template              = COALESCE($5, invoice_number_template),
          kot_prefix                           = COALESCE($6, kot_prefix),
          require_manager_approval_for_cancel  = COALESCE($7, require_manager_approval_for_cancel),
          require_manager_approval_for_reprint = COALESCE($8, require_manager_approval_for_reprint),
          version                              = version + 1
        WHERE outlet_id = $1
        "#,
    )
    .bind(outlet_id)
    .bind(gst_reg_type.as_deref())
    .bind(tax_mode.as_deref())
    .bind(round_off.as_deref())
    .bind(invoice_tpl.as_deref())
    .bind(kot_prefix)
    .bind(req.require_manager_approval_for_cancel)
    .bind(req.require_manager_approval_for_reprint)
    .execute(&mut *tx)
    .await?;

    if let Some(enabled) = req.enabled_channels {
        let upper: Vec<String> = enabled.iter().map(|s| s.trim().to_ascii_uppercase()).collect();
        if upper.is_empty() {
            return Err(AppError::bad_request(
                "CHANNEL_REQUIRED",
                "Enable at least one order channel.",
            ));
        }
        sqlx::query(
            "UPDATE outlet_order_channels SET is_enabled = (upper(channel_code) = ANY($2)) WHERE outlet_id = $1",
        )
        .bind(outlet_id)
        .bind(&upper)
        .execute(&mut *tx)
        .await?;
    }

    sqlx::query(
        "UPDATE outlet_sync_cursors SET settings_version = settings_version + 1, catalog_version = catalog_version + 1, updated_at = now() WHERE outlet_id = $1",
    )
    .bind(outlet_id)
    .execute(&mut *tx)
    .await?;

    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(outlet_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        "OUTLET_SETUP_COMPLETE",
        "outlet",
        Some(outlet_id),
        serde_json::json!({ "outlet_type": outlet_type, "menu_mode": menu_mode }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;

    let all = load_outlet_dtos(&mut tx).await?;
    let dto = all
        .into_iter()
        .find(|o| o.id == outlet_id)
        .ok_or_else(|| AppError::not_found("OUTLET_NOT_FOUND", "Outlet not found"))?;
    tx.commit().await?;

    state.notify_outlet(outlet_id, "OUTLET_UPDATED");
    state.notify_outlet(outlet_id, "SETTINGS_UPDATED");
    state.notify_outlet(outlet_id, "CATALOG_UPDATED");
    Ok(Json(dto))
}

pub async fn clone_outlet(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path((target_id, source_id)): Path<(Uuid, Uuid)>,
    Json(opts): Json<CloneOutletOptions>,
) -> AppResult<Json<CloneOutletSummary>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can clone outlet settings."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let summary = clone_outlet_config_tx(&mut tx, user.tenant_id, source_id, target_id, &opts).await?;
    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(target_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        "OUTLET_CLONE",
        "outlet",
        Some(target_id),
        serde_json::json!({ "source_outlet_id": source_id }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;

    state.notify_outlet(target_id, "SETTINGS_UPDATED");
    if opts.copy_menu_overrides {
        state.notify_outlet(target_id, "CATALOG_UPDATED");
    }
    if opts.copy_floorplan {
        state.notify_outlet(target_id, "TABLES_UPDATED");
    }
    Ok(Json(summary))
}

pub async fn get_outlet_readiness(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<OutletReadiness>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let readiness = fetch_outlet_readiness(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    Ok(Json(readiness))
}
