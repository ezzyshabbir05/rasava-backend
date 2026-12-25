use chrono::{Duration, Utc};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::db::record_audit;
use crate::domain::new_id;
use crate::domain::sync_code::{generate_sync_code, hash_sync_code, mask_sync_code};
use crate::error::{AppError, AppResult};
use crate::services::licensing::fetch_outlet_license;
use crate::routes::outlets::CreatedSyncCodeResponse;

pub struct IssueSyncCodeParams<'a> {
    pub public_api_url: &'a str,
    pub tenant_id: Uuid,
    pub outlet_id: Uuid,
    pub actor_user_id: Uuid,
    pub actor_role: &'a str,
    pub terminal_name: &'a str,
    pub ttl_minutes: Option<i64>,
    pub replace_existing_master: bool,
    pub is_admin_actor: bool,
    pub ip_address: Option<&'a str>,
}

/// Shared single source of truth for issuing Master Station Sync Codes (used by both Owner & Admin routes).
/// Enforces active license, 1 active Master Station (with safe transfer), and 1 active unused code per outlet.
pub async fn issue_sync_code_tx(
    tx: &mut Transaction<'_, Postgres>,
    params: IssueSyncCodeParams<'_>,
) -> AppResult<CreatedSyncCodeResponse> {
    let _lock: (Uuid,) = sqlx::query_as("SELECT id FROM outlet_licenses WHERE outlet_id = $1 FOR UPDATE")
        .bind(params.outlet_id)
        .fetch_one(&mut **tx)
        .await?;

    let lic = fetch_outlet_license(tx, params.outlet_id).await?.into_summary(Utc::now());
    if !lic.allows_pos_access {
        return Err(AppError::forbidden(
            "LICENSE_NOT_ACTIVE",
            "Activate the outlet license before generating a Sync Code.",
        ));
    }

    let active_master: Option<(Uuid, String, String)> = sqlx::query_as(
        "SELECT id, device_code, device_name FROM devices WHERE outlet_id = $1 AND role = 'MASTER_PC' AND status = 'ACTIVE'",
    )
    .bind(params.outlet_id)
    .fetch_optional(&mut **tx)
    .await?;

    let (is_transfer, replaces_device_id) = match active_master {
        Some((master_id, master_code, master_name)) => {
            if !params.replace_existing_master {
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

    sqlx::query(
        "UPDATE sync_codes SET status = 'EXPIRED' WHERE outlet_id = $1 AND status = 'ACTIVE' AND expires_at <= now()",
    )
    .bind(params.outlet_id)
    .execute(&mut **tx)
    .await?;

    let supersede_reason = match (params.is_admin_actor, is_transfer) {
        (true, true) => "Superseded by admin Master transfer code",
        (true, false) => "Superseded by admin Sync Code",
        (false, true) => "Superseded by Master Station transfer code",
        (false, false) => "Superseded by newer Sync Code",
    };
    sqlx::query(
        "UPDATE sync_codes SET status = 'REVOKED', revoked_at = now(), revoked_by = $2, revoked_reason = $3 WHERE outlet_id = $1 AND status = 'ACTIVE'",
    )
    .bind(params.outlet_id)
    .bind(params.actor_user_id)
    .bind(supersede_reason)
    .execute(&mut **tx)
    .await?;

    let terminal_name = params.terminal_name.trim().to_string();
    if terminal_name.chars().count() < 2 || terminal_name.chars().count() > 80 {
        return Err(AppError::bad_request(
            "INVALID_TERMINAL_NAME",
            "Terminal name must be between 2 and 80 characters.",
        ));
    }

    let ttl_mins = params.ttl_minutes.unwrap_or(15).clamp(5, 1440);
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
    .bind(params.tenant_id)
    .bind(params.outlet_id)
    .bind(&code_hash)
    .bind(&masked)
    .bind(expires_at)
    .bind(params.actor_user_id)
    .bind(&assigned_device_code)
    .bind(&terminal_name)
    .bind(is_transfer)
    .bind(replaces_device_id)
    .execute(&mut **tx)
    .await?;

    let audit_action = match (params.is_admin_actor, is_transfer) {
        (true, true) => "ADMIN_SYNC_CODE_TRANSFER_CREATE",
        (true, false) => "ADMIN_SYNC_CODE_CREATE",
        (false, true) => "SYNC_CODE_TRANSFER_CREATE",
        (false, false) => "SYNC_CODE_CREATE",
    };
    record_audit(
        tx,
        Some(params.tenant_id),
        Some(params.outlet_id),
        Some(params.actor_user_id),
        Some(params.actor_role),
        audit_action,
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
        params.ip_address,
    )
    .await?;

    let qr_payload = serde_json::json!({
        "api": params.public_api_url,
        "code": raw_code,
        "outlet_id": params.outlet_id,
        "device_code": assigned_device_code,
        "device_name": terminal_name,
        "role": "MASTER_PC",
        "transfer": is_transfer,
    })
    .to_string();

    Ok(CreatedSyncCodeResponse {
        id,
        outlet_id: params.outlet_id,
        code: raw_code,
        code_masked: masked,
        device_code: assigned_device_code,
        device_name: terminal_name,
        role: "MASTER_PC".to_string(),
        is_transfer,
        replaces_device_id,
        qr_payload,
        expires_at,
    })
}

/// Shared single source of truth for revoking an active device, clearing its rotating token,
/// and invalidating any lingering transfer Sync Codes targeting that device.
pub async fn revoke_device_tx(
    tx: &mut Transaction<'_, Postgres>,
    device_id: Uuid,
    actor_user_id: Uuid,
    actor_role: &str,
    reason: &str,
    audit_action: &str,
    ip_address: Option<&str>,
) -> AppResult<Uuid> {
    let updated: Option<(Uuid, Uuid)> = sqlx::query_as(
        "UPDATE devices SET status = 'REVOKED', revoked_at = now(), revoked_reason = $2 WHERE id = $1 AND status = 'ACTIVE' RETURNING tenant_id, outlet_id",
    )
    .bind(device_id)
    .bind(reason)
    .fetch_optional(&mut **tx)
    .await?;
    let Some((tenant_id, outlet_id)) = updated else {
        return Err(AppError::not_found("DEVICE_NOT_FOUND", "Active device not found"));
    };

    sqlx::query("DELETE FROM device_tokens WHERE device_id = $1")
        .bind(device_id)
        .execute(&mut **tx)
        .await?;
    sqlx::query(
        "UPDATE sync_codes SET status = 'REVOKED', revoked_at = now(), revoked_by = $2, revoked_reason = 'Target Master Station revoked' WHERE replaces_device_id = $1 AND status = 'ACTIVE'",
    )
    .bind(device_id)
    .bind(actor_user_id)
    .execute(&mut **tx)
    .await?;

    record_audit(
        tx,
        Some(tenant_id),
        Some(outlet_id),
        Some(actor_user_id),
        Some(actor_role),
        audit_action,
        "device",
        Some(device_id),
        serde_json::json!({}),
        ip_address,
    )
    .await?;

    Ok(outlet_id)
}
