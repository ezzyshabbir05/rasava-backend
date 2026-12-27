use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::db::record_audit;
use crate::domain::new_id;
use crate::domain::pairing_code::{code_prefix, hash_user_code, is_valid_user_code_format};
use crate::error::{AppError, AppResult};
use crate::services::licensing::fetch_outlet_license;

#[derive(Debug, Clone, Serialize)]
pub struct OutletReadiness {
    pub setup_completed: bool,
    pub outlet_type: String,
    pub menu_mode: String,
    pub tables_recommended: bool,
    pub enabled_channels_count: i64,
    pub license_active: bool,
    pub active_staff_count: i64,
    pub active_menu_items_count: i64,
    pub active_tables_count: i64,
    pub missing_requirements: Vec<String>,
    pub ready_for_pairing: bool,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct MasterStationDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub station_code: String,
    pub display_name: String,
    pub status: String,
    pub has_previous_hardware: bool,
    pub hostname: Option<String>,
    pub os_info: Option<String>,
    pub app_version: Option<String>,
    pub last_ip: Option<String>,
    pub last_seen_at: Option<DateTime<Utc>>,
    pub paired_at: Option<DateTime<Utc>>,
    pub revoked_at: Option<DateTime<Utc>>,
    pub revoked_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct MasterStationEventDto {
    pub id: Uuid,
    pub event_type: String,
    pub hostname: Option<String>,
    pub ip_address: Option<String>,
    pub actor_role: Option<String>,
    pub reason: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PairingLookupResponse {
    pub request_id: Uuid,
    pub user_code_masked: String,
    pub hostname: Option<String>,
    pub os_info: Option<String>,
    pub app_version: Option<String>,
    pub ip_address: Option<String>,
    pub expires_at: DateTime<Utc>,
    /// Populated when `outlet_id` was provided to `/lookup`.
    pub is_same_hardware: Option<bool>,
    pub current_station_status: Option<String>,
    pub current_station_code: Option<String>,
    pub current_hostname: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PairingApprovalResponse {
    pub request_id: Uuid,
    pub outlet_id: Uuid,
    pub station_code: String,
    pub is_same_hardware: bool,
    pub replaces_active: bool,
    pub expires_at: DateTime<Utc>,
}

pub async fn ensure_master_station_tx(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
    outlet_code: &str,
) -> AppResult<(Uuid, String)> {
    let station_code = format!("MS-{}", outlet_code.trim().to_ascii_uppercase());
    let row: (Uuid, String) = sqlx::query_as(
        r#"
        INSERT INTO outlet_master_stations (id, tenant_id, outlet_id, station_code, display_name, status)
        VALUES ($1, $2, $3, $4, 'Main Billing Counter', 'UNPAIRED')
        ON CONFLICT (outlet_id) DO UPDATE SET outlet_id = EXCLUDED.outlet_id
        RETURNING id, station_code
        "#,
    )
    .bind(new_id())
    .bind(tenant_id)
    .bind(outlet_id)
    .bind(&station_code)
    .fetch_one(&mut **tx)
    .await?;
    Ok(row)
}

pub async fn fetch_outlet_readiness(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
) -> AppResult<OutletReadiness> {
    let (outlet_type, menu_mode, setup_completed_at): (String, String, Option<DateTime<Utc>>) =
        sqlx::query_as(
            "SELECT outlet_type::text, menu_mode::text, setup_completed_at FROM outlets WHERE id = $1",
        )
        .bind(outlet_id)
        .fetch_one(&mut **tx)
        .await?;
    let setup_completed = setup_completed_at.is_some();
    let tables_recommended = crate::services::outlet_clone::outlet_type_recommends_tables(&outlet_type);

    let lic = fetch_outlet_license(tx, outlet_id).await?.into_summary(Utc::now());
    let license_active = lic.allows_pos_access;

    let active_staff_count: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(DISTINCT sp.id)::bigint
        FROM staff_profiles sp
        JOIN staff_outlet_assignments soa ON soa.staff_id = sp.id
        WHERE soa.outlet_id = $1 AND sp.is_active = TRUE
        "#,
    )
    .bind(outlet_id)
    .fetch_one(&mut **tx)
    .await?;

    let active_menu_items_count: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)::bigint
        FROM menu_items mi
        LEFT JOIN outlet_item_overrides oio
          ON oio.item_id = mi.id AND oio.outlet_id = $2
        WHERE mi.tenant_id = $1
          AND mi.is_active = TRUE
          AND (
            mi.scope_outlet_id = $2
            OR (
              mi.scope_outlet_id IS NULL
              AND (
                ($3 = 'INHERIT_MASTER' AND COALESCE(oio.is_active, TRUE) = TRUE)
                OR ($3 = 'CUSTOM' AND COALESCE(oio.is_active, FALSE) = TRUE)
              )
            )
          )
        "#,
    )
    .bind(tenant_id)
    .bind(outlet_id)
    .bind(&menu_mode)
    .fetch_one(&mut **tx)
    .await?;

    let active_tables_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM dining_tables WHERE outlet_id = $1 AND is_active = TRUE",
    )
    .bind(outlet_id)
    .fetch_one(&mut **tx)
    .await?;

    let enabled_channels_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM outlet_order_channels WHERE outlet_id = $1 AND is_enabled = TRUE",
    )
    .bind(outlet_id)
    .fetch_one(&mut **tx)
    .await?;

    let mut missing_requirements = Vec::new();
    if !setup_completed {
        missing_requirements.push("Complete outlet setup".into());
    }
    if !license_active {
        missing_requirements.push("Active outlet license".into());
    }
    if active_staff_count < 1 {
        missing_requirements.push("At least 1 active staff user assigned to this outlet".into());
    }

    Ok(OutletReadiness {
        setup_completed,
        outlet_type,
        menu_mode,
        tables_recommended,
        enabled_channels_count,
        license_active,
        active_staff_count,
        active_menu_items_count,
        active_tables_count,
        ready_for_pairing: missing_requirements.is_empty(),
        missing_requirements,
    })
}

pub async fn fetch_station_dto(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
) -> AppResult<MasterStationDto> {
    let row = sqlx::query_as::<_, MasterStationDto>(
        r#"
        SELECT
          id, outlet_id, station_code, display_name, status::text AS status,
          (COALESCE(last_hardware_id_hash, hardware_id_hash) IS NOT NULL) AS has_previous_hardware,
          hostname, os_info, app_version, last_ip, last_seen_at, paired_at, revoked_at, revoked_reason
        FROM outlet_master_stations
        WHERE outlet_id = $1
        "#,
    )
    .bind(outlet_id)
    .fetch_one(&mut **tx)
    .await?;
    Ok(row)
}

pub async fn list_station_events(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
    limit: i64,
) -> AppResult<Vec<MasterStationEventDto>> {
    let rows = sqlx::query_as::<_, MasterStationEventDto>(
        r#"
        SELECT
          id, event_type, hostname, ip_address, actor_role, reason, created_at
        FROM master_station_events
        WHERE outlet_id = $1
        ORDER BY created_at DESC
        LIMIT $2
        "#,
    )
    .bind(outlet_id)
    .bind(limit.clamp(1, 200))
    .fetch_all(&mut **tx)
    .await?;
    Ok(rows)
}

#[allow(clippy::too_many_arguments)]
pub async fn record_station_event(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
    station_id: Uuid,
    event_type: &str,
    hostname: Option<&str>,
    hardware_id_hash: Option<&str>,
    ip_address: Option<&str>,
    actor_user_id: Option<Uuid>,
    actor_role: Option<&str>,
    reason: Option<&str>,
) -> AppResult<()> {
    sqlx::query(
        r#"
        INSERT INTO master_station_events
          (id, tenant_id, outlet_id, station_id, event_type,
           hostname, hardware_id_hash, ip_address, actor_user_id, actor_role, reason)
        VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        "#,
    )
    .bind(new_id())
    .bind(tenant_id)
    .bind(outlet_id)
    .bind(station_id)
    .bind(event_type)
    .bind(hostname)
    .bind(hardware_id_hash)
    .bind(ip_address)
    .bind(actor_user_id)
    .bind(actor_role)
    .bind(reason)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn record_pairing_attempt(
    pool: &sqlx::PgPool,
    action: &str,
    ip: &str,
    prefix: Option<&str>,
    outcome: &str,
    outlet_id: Option<Uuid>,
) {
    let _ = sqlx::query(
        "INSERT INTO pairing_attempts (id, action, ip_address, code_prefix, outcome, outlet_id) VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(new_id())
    .bind(action)
    .bind(ip)
    .bind(prefix)
    .bind(outcome)
    .bind(outlet_id)
    .execute(pool)
    .await;
}

pub async fn check_pairing_rate_limit(
    pool: &sqlx::PgPool,
    action: &str,
    ip: &str,
    window_mins: i32,
    max_failed: i64,
    max_total: i64,
) -> AppResult<()> {
    let (failed_cnt, total_cnt): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
          COUNT(*) FILTER (WHERE outcome <> 'SUCCESS')::bigint,
          COUNT(*)::bigint
        FROM pairing_attempts
        WHERE action = $1
          AND ip_address = $2
          AND attempted_at > now() - make_interval(mins => $3::int)
        "#,
    )
    .bind(action)
    .bind(ip)
    .bind(window_mins)
    .fetch_one(pool)
    .await?;

    if failed_cnt >= max_failed || total_cnt >= max_total {
        return Err(AppError::too_many_requests(
            "PAIRING_RATE_LIMITED",
            "Too many pairing attempts from this network. Please wait a few minutes and try again.",
        ));
    }
    Ok(())
}

pub async fn lookup_pairing_request_tx(
    tx: &mut Transaction<'_, Postgres>,
    raw_code: &str,
    outlet_id: Option<Uuid>,
) -> AppResult<(PairingLookupResponse, Option<String>)> {
    if !is_valid_user_code_format(raw_code) {
        return Err(AppError::bad_request(
            "PAIRING_CODE_INVALID_FORMAT",
            "Pairing code must be 6 characters (XXX-XXX) without 0, O, 1, or I.",
        ));
    }
    let prefix = code_prefix(raw_code);
    let hash = hash_user_code(raw_code);
    let now = Utc::now();

    type ReqRow = (
        Uuid,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        String,
        DateTime<Utc>,
    );
    let row: Option<ReqRow> = sqlx::query_as(
        r#"
        SELECT
          id, user_code_masked, hardware_id_hash, hostname, os_info, app_version, ip_address,
          status::text, expires_at
        FROM pairing_requests
        WHERE user_code_hash = $1
        "#,
    )
    .bind(&hash)
    .fetch_optional(&mut **tx)
    .await?;

    let Some((req_id, masked, req_hw, hostname, os_info, app_version, ip_address, status_text, expires_at)) = row else {
        return Err(AppError::not_found("PAIRING_CODE_INVALID", "Pairing code not found or expired."));
    };
    if status_text != "PENDING" {
        return match status_text.as_str() {
            "APPROVED" | "CONSUMED" => Err(AppError::conflict("PAIRING_CODE_USED", "This pairing code has already been used.")),
            "REJECTED" => Err(AppError::forbidden("PAIRING_CODE_REJECTED", "This pairing code was rejected.")),
            _ => Err(AppError::unauthorized("PAIRING_CODE_EXPIRED", "This pairing code has expired. Generate a new code on the billing PC.")),
        };
    }
    if expires_at <= now {
        sqlx::query("UPDATE pairing_requests SET status = 'EXPIRED' WHERE id = $1")
            .bind(req_id)
            .execute(&mut **tx)
            .await?;
        return Err(AppError::unauthorized(
            "PAIRING_CODE_EXPIRED",
            "This pairing code has expired. Generate a new code on the billing PC.",
        ));
    }

    let (mut is_same_hardware, mut current_status, mut current_code, mut current_hostname) =
        (None, None, None, None);
    if let Some(oid) = outlet_id {
        type StationHwRow = (String, String, Option<String>, Option<String>, Option<String>);
        let st: Option<StationHwRow> = sqlx::query_as(
            r#"
            SELECT status::text, station_code, hostname, hardware_id_hash, last_hardware_id_hash
            FROM outlet_master_stations
            WHERE outlet_id = $1
            "#,
        )
        .bind(oid)
        .fetch_optional(&mut **tx)
        .await?;
        if let Some((status, code, st_host, curr_hw, last_hw)) = st {
            let known_hw = curr_hw.or(last_hw);
            is_same_hardware = Some(
                known_hw.is_some()
                    && req_hw.is_some()
                    && known_hw.as_deref() == req_hw.as_deref(),
            );
            current_status = Some(status);
            current_code = Some(code);
            current_hostname = st_host;
        }
    }

    Ok((
        PairingLookupResponse {
            request_id: req_id,
            user_code_masked: masked,
            hostname,
            os_info,
            app_version,
            ip_address,
            expires_at,
            is_same_hardware,
            current_station_status: current_status,
            current_station_code: current_code,
            current_hostname,
        },
        if prefix.is_empty() { None } else { Some(prefix) },
    ))
}

#[allow(clippy::too_many_arguments)]
pub async fn approve_pairing_request_tx(
    tx: &mut Transaction<'_, Postgres>,
    raw_code: &str,
    tenant_id: Uuid,
    outlet_id: Uuid,
    actor_user_id: Uuid,
    actor_role: &str,
    display_name: Option<&str>,
    replace_existing: bool,
    ip_address: Option<&str>,
) -> AppResult<PairingApprovalResponse> {
    if !is_valid_user_code_format(raw_code) {
        return Err(AppError::bad_request(
            "PAIRING_CODE_INVALID_FORMAT",
            "Pairing code must be 6 characters (XXX-XXX) without 0, O, 1, or I.",
        ));
    }

    // Lock outlet license & permanent station row to prevent concurrent approvals racing
    let _lic_lock: (Uuid,) = sqlx::query_as("SELECT id FROM outlet_licenses WHERE outlet_id = $1 FOR UPDATE")
        .bind(outlet_id)
        .fetch_one(&mut **tx)
        .await?;

    let readiness = fetch_outlet_readiness(tx, tenant_id, outlet_id).await?;
    if !readiness.license_active {
        return Err(AppError::forbidden(
            "LICENSE_NOT_ACTIVE",
            "Activate the outlet license before linking a Master Billing Station.",
        ));
    }
    if !readiness.ready_for_pairing {
        return Err(AppError::bad_request(
            "SETUP_INCOMPLETE",
            format!(
                "Complete outlet setup before linking a Master Station: {}.",
                readiness.missing_requirements.join(", ")
            ),
        ));
    }

    let hash = hash_user_code(raw_code);
    let now = Utc::now();
    type LockReqRow = (Uuid, String, Option<String>, DateTime<Utc>, String);
    let req_row: Option<LockReqRow> = sqlx::query_as(
        "SELECT id, status::text, hardware_id_hash, expires_at, user_code_masked FROM pairing_requests WHERE user_code_hash = $1 FOR UPDATE",
    )
    .bind(&hash)
    .fetch_optional(&mut **tx)
    .await?;

    let Some((req_id, status_text, req_hw, expires_at, masked)) = req_row else {
        return Err(AppError::not_found("PAIRING_CODE_INVALID", "Pairing code not found or expired."));
    };
    if status_text != "PENDING" {
        return Err(AppError::conflict("PAIRING_CODE_USED", "This pairing code is no longer pending."));
    }
    if expires_at <= now {
        sqlx::query("UPDATE pairing_requests SET status = 'EXPIRED' WHERE id = $1")
            .bind(req_id)
            .execute(&mut **tx)
            .await?;
        return Err(AppError::unauthorized("PAIRING_CODE_EXPIRED", "This pairing code has expired."));
    }

    let station: (Uuid, String, String, Option<String>, Option<String>) = sqlx::query_as(
        r#"
        SELECT id, station_code, status::text, hardware_id_hash, last_hardware_id_hash
        FROM outlet_master_stations
        WHERE outlet_id = $1
        FOR UPDATE
        "#,
    )
    .bind(outlet_id)
    .fetch_one(&mut **tx)
    .await?;
    let (station_id, station_code, st_status, curr_hw, last_hw) = station;

    let replaces_active = st_status == "ACTIVE";
    if replaces_active && !replace_existing {
        return Err(AppError::conflict(
            "MASTER_ALREADY_ACTIVE",
            format!("Master Station {station_code} is already active. Confirm replacement to link this PC."),
        ));
    }

    let known_hw = curr_hw.or(last_hw);
    let is_same_hardware = known_hw.is_some()
        && req_hw.is_some()
        && known_hw.as_deref() == req_hw.as_deref();

    if let Some(name) = display_name.map(str::trim).filter(|s| s.chars().count() >= 2 && s.chars().count() <= 80) {
        sqlx::query("UPDATE outlet_master_stations SET display_name = $2 WHERE id = $1")
            .bind(station_id)
            .bind(name)
            .execute(&mut **tx)
            .await?;
    }

    // Supersede any older unconsumed APPROVED request targeting this same outlet
    sqlx::query(
        "UPDATE pairing_requests SET status = 'EXPIRED' WHERE approved_outlet_id = $1 AND status = 'APPROVED' AND id <> $2",
    )
    .bind(outlet_id)
    .bind(req_id)
    .execute(&mut **tx)
    .await?;

    sqlx::query(
        r#"
        UPDATE pairing_requests
        SET status = 'APPROVED',
            approved_tenant_id = $2,
            approved_outlet_id = $3,
            approved_by = $4,
            approved_at = now(),
            is_same_hardware = $5
        WHERE id = $1
        "#,
    )
    .bind(req_id)
    .bind(tenant_id)
    .bind(outlet_id)
    .bind(actor_user_id)
    .bind(is_same_hardware)
    .execute(&mut **tx)
    .await?;

    record_audit(
        tx,
        Some(tenant_id),
        Some(outlet_id),
        Some(actor_user_id),
        Some(actor_role),
        if replaces_active {
            "STATION_PAIRING_APPROVE_REPLACE"
        } else {
            "STATION_PAIRING_APPROVE"
        },
        "pairing_request",
        Some(req_id),
        serde_json::json!({
            "station_code": station_code,
            "code_masked": masked,
            "is_same_hardware": is_same_hardware,
            "replaces_active": replaces_active,
        }),
        ip_address,
    )
    .await?;

    Ok(PairingApprovalResponse {
        request_id: req_id,
        outlet_id,
        station_code,
        is_same_hardware,
        replaces_active,
        expires_at,
    })
}

pub async fn revoke_station_tx(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
    actor_user_id: Uuid,
    actor_role: &str,
    reason: &str,
    audit_action: &str,
    ip_address: Option<&str>,
) -> AppResult<(Uuid, String)> {
    type RevokeStationRow = (Uuid, Uuid, String, Option<String>, Option<String>);
    let row: Option<RevokeStationRow> = sqlx::query_as(
        r#"
        SELECT id, tenant_id, station_code, hardware_id_hash, hostname
        FROM outlet_master_stations
        WHERE outlet_id = $1 AND status = 'ACTIVE'
        FOR UPDATE
        "#,
    )
    .bind(outlet_id)
    .fetch_optional(&mut **tx)
    .await?;
    let Some((station_id, tenant_id, station_code, hw_hash, hostname)) = row else {
        return Err(AppError::not_found("STATION_NOT_ACTIVE", "No active Master Billing Station to revoke."));
    };

    sqlx::query(
        r#"
        UPDATE outlet_master_stations
        SET status = 'REVOKED',
            last_hardware_id_hash = COALESCE(hardware_id_hash, last_hardware_id_hash),
            hardware_id_hash = NULL,
            device_pubkey_b64 = NULL,
            revoked_at = now(),
            revoked_reason = $2
        WHERE id = $1
        "#,
    )
    .bind(station_id)
    .bind(reason)
    .execute(&mut **tx)
    .await?;

    sqlx::query("DELETE FROM master_station_tokens WHERE station_id = $1")
        .bind(station_id)
        .execute(&mut **tx)
        .await?;

    sqlx::query(
        "UPDATE outlet_licenses SET license_version = license_version + 1 WHERE outlet_id = $1",
    )
    .bind(outlet_id)
    .execute(&mut **tx)
    .await?;

    // Cancel any unconsumed approved pairing requests targeting this outlet
    sqlx::query(
        "UPDATE pairing_requests SET status = 'REJECTED', rejected_reason = 'Station revoked' WHERE approved_outlet_id = $1 AND status = 'APPROVED'",
    )
    .bind(outlet_id)
    .execute(&mut **tx)
    .await?;

    record_station_event(
        tx,
        tenant_id,
        outlet_id,
        station_id,
        "REVOKED",
        hostname.as_deref(),
        hw_hash.as_deref(),
        ip_address,
        Some(actor_user_id),
        Some(actor_role),
        Some(reason),
    )
    .await?;

    record_audit(
        tx,
        Some(tenant_id),
        Some(outlet_id),
        Some(actor_user_id),
        Some(actor_role),
        audit_action,
        "master_station",
        Some(station_id),
        serde_json::json!({ "station_code": station_code, "reason": reason }),
        ip_address,
    )
    .await?;

    Ok((station_id, station_code))
}

#[cfg(test)]
mod tests {
    #[test]
    fn permanent_station_code_follows_outlet_code() {
        assert_eq!(format!("MS-{}", "out-123".to_ascii_uppercase()), "MS-OUT-123");
    }
}
