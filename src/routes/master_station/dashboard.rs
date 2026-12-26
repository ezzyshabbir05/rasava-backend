use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use uuid::Uuid;

use super::{
    clean_opt, ApproveRequest, LookupRequest, MasterStationDetailResponse, RejectRequest,
    RenameStationRequest,
};
use crate::auth::{extract_client_ip, AdminUser, TenantUser};
use crate::db::{begin_admin_tx, begin_tenant_tx, record_audit};
use crate::domain::pairing_code::{code_prefix, hash_user_code, is_valid_user_code_format};
use crate::error::{AppError, AppResult};
use crate::services::station_ops::{
    approve_pairing_request_tx, check_pairing_rate_limit, fetch_station_dto, list_station_events,
    lookup_pairing_request_tx, record_pairing_attempt, record_station_event, revoke_station_tx,
    MasterStationDto, PairingApprovalResponse, PairingLookupResponse,
};
use crate::state::AppState;

pub async fn get_outlet_station(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<MasterStationDetailResponse>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let station = fetch_station_dto(&mut tx, outlet_id).await?;
    let events = list_station_events(&mut tx, outlet_id, 100).await?;
    tx.commit().await?;
    Ok(Json(MasterStationDetailResponse { station, events }))
}

pub async fn rename_outlet_station(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<RenameStationRequest>,
) -> AppResult<Json<MasterStationDto>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let name = req.display_name.trim();
    if name.chars().count() < 2 || name.chars().count() > 80 {
        return Err(AppError::bad_request("INVALID_NAME", "Counter name must be 2–80 characters."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let station_id: Uuid = sqlx::query_scalar(
        "UPDATE outlet_master_stations SET display_name = $2 WHERE outlet_id = $1 RETURNING id",
    )
    .bind(outlet_id)
    .bind(name)
    .fetch_one(&mut *tx)
    .await?;
    record_station_event(
        &mut tx,
        user.tenant_id,
        outlet_id,
        station_id,
        "RENAMED",
        None,
        None,
        extract_client_ip(&headers).as_deref(),
        Some(user.user_id),
        Some(user.role.as_str()),
        Some(name),
    )
    .await?;
    let dto = fetch_station_dto(&mut tx, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "STATION_UPDATED");
    Ok(Json(dto))
}

pub async fn revoke_outlet_station(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    revoke_station_tx(
        &mut tx,
        outlet_id,
        user.user_id,
        user.role.as_str(),
        "Revoked from Owner Dashboard",
        "STATION_REVOKE",
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "STATION_REVOKED");
    Ok(StatusCode::NO_CONTENT)
}

pub async fn lookup_pairing_code(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Json(req): Json<LookupRequest>,
) -> AppResult<Json<PairingLookupResponse>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let ip = extract_client_ip(&headers);
    let ip_key = ip.as_deref().unwrap_or("unknown");
    check_pairing_rate_limit(&state.db, "LOOKUP", ip_key, 15, 20, 60).await?;

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let result = lookup_pairing_request_tx(&mut tx, &req.code, req.outlet_id).await;
    match result {
        Ok((resp, prefix)) => {
            tx.commit().await?;
            record_pairing_attempt(&state.db, "LOOKUP", ip_key, prefix.as_deref(), "SUCCESS", req.outlet_id).await;
            Ok(Json(resp))
        }
        Err(err) => {
            drop(tx);
            let prefix = code_prefix(&req.code);
            let p_opt = if prefix.is_empty() { None } else { Some(prefix.as_str()) };
            record_pairing_attempt(&state.db, "LOOKUP", ip_key, p_opt, err.code, req.outlet_id).await;
            Err(err)
        }
    }
}

pub async fn approve_pairing_code(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Json(req): Json<ApproveRequest>,
) -> AppResult<Json<PairingApprovalResponse>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let ip = extract_client_ip(&headers);
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let resp = approve_pairing_request_tx(
        &mut tx,
        &req.code,
        user.tenant_id,
        req.outlet_id,
        user.user_id,
        user.role.as_str(),
        req.display_name.as_deref(),
        req.replace_existing,
        ip.as_deref(),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(resp))
}

pub async fn reject_pairing_code(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Json(req): Json<RejectRequest>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let ip = extract_client_ip(&headers);
    let ip_key = ip.as_deref().unwrap_or("unknown");
    check_pairing_rate_limit(&state.db, "REJECT", ip_key, 15, 20, 60).await?;

    if !is_valid_user_code_format(&req.code) {
        let prefix = code_prefix(&req.code);
        let p_opt = if prefix.is_empty() { None } else { Some(prefix.as_str()) };
        record_pairing_attempt(&state.db, "REJECT", ip_key, p_opt, "PAIRING_CODE_INVALID_FORMAT", None).await;
        return Err(AppError::bad_request(
            "PAIRING_CODE_INVALID_FORMAT",
            "Pairing code must be 6 characters (XXX-XXX) without 0, O, 1, or I.",
        ));
    }

    let hash = hash_user_code(&req.code);
    let reason = clean_opt(req.reason.as_deref(), 200);
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let rejected_id: Option<Uuid> = sqlx::query_scalar(
        "UPDATE pairing_requests SET status = 'REJECTED', rejected_reason = COALESCE($2, 'Rejected by owner') WHERE user_code_hash = $1 AND status = 'PENDING' RETURNING id",
    )
    .bind(&hash)
    .bind(reason.as_deref())
    .fetch_optional(&mut *tx)
    .await?;

    let prefix = code_prefix(&req.code);
    let p_opt = if prefix.is_empty() { None } else { Some(prefix.as_str()) };
    if let Some(req_id) = rejected_id {
        record_audit(
            &mut tx,
            Some(user.tenant_id),
            None,
            Some(user.user_id),
            Some(user.role.as_str()),
            "STATION_PAIRING_REJECT",
            "pairing_request",
            Some(req_id),
            serde_json::json!({ "code_prefix": p_opt, "reason": reason }),
            ip.as_deref(),
        )
        .await?;
        tx.commit().await?;
        record_pairing_attempt(&state.db, "REJECT", ip_key, p_opt, "SUCCESS", None).await;
    } else {
        tx.commit().await?;
        record_pairing_attempt(&state.db, "REJECT", ip_key, p_opt, "PAIRING_CODE_INVALID", None).await;
    }
    Ok(StatusCode::NO_CONTENT)
}

// Admin endpoints
pub async fn admin_get_station(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<MasterStationDetailResponse>> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let station = fetch_station_dto(&mut tx, outlet_id).await?;
    let events = list_station_events(&mut tx, outlet_id, 100).await?;
    tx.commit().await?;
    Ok(Json(MasterStationDetailResponse { station, events }))
}

pub async fn admin_approve_pairing(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<ApproveRequest>,
) -> AppResult<Json<PairingApprovalResponse>> {
    let mut tx = begin_admin_tx(&state.db).await?;
    let tenant_id: Uuid = sqlx::query_scalar("SELECT tenant_id FROM outlets WHERE id = $1")
        .bind(outlet_id)
        .fetch_one(&mut *tx)
        .await?;
    let resp = approve_pairing_request_tx(
        &mut tx,
        &req.code,
        tenant_id,
        outlet_id,
        admin.0.user_id,
        admin.0.role.as_str(),
        req.display_name.as_deref(),
        req.replace_existing,
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(resp))
}

pub async fn admin_lookup_pairing(
    State(state): State<AppState>,
    headers: HeaderMap,
    _admin: AdminUser,
    Json(req): Json<LookupRequest>,
) -> AppResult<Json<PairingLookupResponse>> {
    let ip = extract_client_ip(&headers);
    let ip_key = ip.as_deref().unwrap_or("unknown");
    check_pairing_rate_limit(&state.db, "LOOKUP", ip_key, 15, 30, 100).await?;

    let mut tx = begin_admin_tx(&state.db).await?;
    let result = lookup_pairing_request_tx(&mut tx, &req.code, req.outlet_id).await;
    match result {
        Ok((resp, prefix)) => {
            tx.commit().await?;
            record_pairing_attempt(&state.db, "LOOKUP", ip_key, prefix.as_deref(), "SUCCESS", req.outlet_id).await;
            Ok(Json(resp))
        }
        Err(err) => {
            drop(tx);
            let prefix = code_prefix(&req.code);
            let p_opt = if prefix.is_empty() { None } else { Some(prefix.as_str()) };
            record_pairing_attempt(&state.db, "LOOKUP", ip_key, p_opt, err.code, req.outlet_id).await;
            Err(err)
        }
    }
}

pub async fn admin_revoke_station(
    State(state): State<AppState>,
    headers: HeaderMap,
    admin: AdminUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let mut tx = begin_admin_tx(&state.db).await?;
    revoke_station_tx(
        &mut tx,
        outlet_id,
        admin.0.user_id,
        admin.0.role.as_str(),
        "Revoked by platform admin",
        "ADMIN_STATION_REVOKE",
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "STATION_REVOKED");
    Ok(StatusCode::NO_CONTENT)
}

