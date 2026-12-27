use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use uuid::Uuid;

use super::{
    clean_opt, load_outlet_snapshot, validate_hardware_hash, PairingInitRequest,
    PairingInitResponse, PairingPollRequest, PairingPollResponse, PAIRING_POLL_INTERVAL_SECS,
    PAIRING_TTL_MINUTES,
};
use crate::auth::{extract_client_ip, generate_device_token};
use crate::db::{begin_admin_tx, record_audit};
use crate::domain::lease::verifying_key_from_b64;
use crate::domain::new_id;
use crate::domain::pairing_code::{
    code_prefix, generate_poll_secret, generate_user_code, hash_poll_secret, hash_user_code,
    mask_user_code,
};
use crate::error::{AppError, AppResult};
use crate::services::licensing::{fetch_outlet_license, issue_signed_lease};
use crate::services::station_ops::{check_pairing_rate_limit, record_pairing_attempt, record_station_event};
use crate::state::AppState;

/// RFC 8628 Step 1 — Billing PC initiates pairing, receives short 6-char code + QR + private `poll_secret`.
pub async fn pairing_init(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<PairingInitRequest>,
) -> AppResult<(StatusCode, Json<PairingInitResponse>)> {
    let _client_proto = crate::protocol::check_protocol_compat(&headers)?;
    let ip = extract_client_ip(&headers);
    let ip_key = ip.as_deref().unwrap_or("unknown");

    check_pairing_rate_limit(&state.db, "INIT", ip_key, 15, 20, 40).await?;

    if verifying_key_from_b64(&req.device_pubkey_b64).is_err() {
        record_pairing_attempt(&state.db, "INIT", ip_key, None, "BAD_PUBKEY", None).await;
        return Err(AppError::bad_request(
            "INVALID_TERMINAL_KEY",
            "Invalid terminal security key.",
        ));
    }
    let hw_hash = validate_hardware_hash(req.hardware_id_hash.as_deref())?;
    let hostname = clean_opt(req.hostname.as_deref(), 80);
    let os_info = clean_opt(req.os_info.as_deref(), 120);
    let app_version = clean_opt(req.app_version.as_deref(), 40);

    let now = Utc::now();
    let expires_at = now + ChronoDuration::minutes(PAIRING_TTL_MINUTES);
    let poll_secret = generate_poll_secret();
    let poll_hash = hash_poll_secret(&poll_secret);
    let req_id = new_id();
    let pubkey_trimmed = req.device_pubkey_b64.trim();

    // Expire any stale pending pairing requests from the same PC or key before issuing a new code.
    if let Some(hw) = hw_hash.as_deref() {
        sqlx::query(
            "UPDATE pairing_requests SET status = 'EXPIRED' WHERE status = 'PENDING' AND (device_pubkey_b64 = $1 OR hardware_id_hash = $2)",
        )
        .bind(pubkey_trimmed)
        .bind(hw)
        .execute(&state.db)
        .await?;
    } else {
        sqlx::query(
            "UPDATE pairing_requests SET status = 'EXPIRED' WHERE status = 'PENDING' AND device_pubkey_b64 = $1",
        )
        .bind(pubkey_trimmed)
        .execute(&state.db)
        .await?;
    }

    let mut user_code = generate_user_code();
    let mut inserted = false;
    for _ in 0..5 {
        let code_hash = hash_user_code(&user_code);
        let masked = mask_user_code(&user_code);
        let res = sqlx::query(
            r#"
            INSERT INTO pairing_requests
              (id, user_code_hash, user_code_masked, poll_secret_hash, device_pubkey_b64,
               hardware_id_hash, hostname, os_info, app_version, ip_address, expires_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            "#,
        )
        .bind(req_id)
        .bind(&code_hash)
        .bind(&masked)
        .bind(&poll_hash)
        .bind(pubkey_trimmed)
        .bind(hw_hash.as_deref())
        .bind(hostname.as_deref())
        .bind(os_info.as_deref())
        .bind(app_version.as_deref())
        .bind(ip.as_deref())
        .bind(expires_at)
        .execute(&state.db)
        .await;
        match res {
            Ok(_) => {
                inserted = true;
                break;
            }
            Err(_) => {
                user_code = generate_user_code();
            }
        }
    }
    if !inserted {
        return Err(AppError::internal("failed to allocate unique pairing code"));
    }

    let prefix = code_prefix(&user_code);
    record_pairing_attempt(&state.db, "INIT", ip_key, Some(&prefix), "SUCCESS", None).await;

    let web_base = state.config.public_web_url.trim_end_matches('/');
    let verify_url = format!("{web_base}/#/link?code={user_code}");

    Ok((
        StatusCode::CREATED,
        Json(PairingInitResponse {
            request_id: req_id,
            user_code,
            poll_secret,
            verify_url,
            expires_at,
            poll_interval_secs: PAIRING_POLL_INTERVAL_SECS,
        }),
    ))
}

/// Cancels an active pending pairing request from the initiating billing PC using its private `poll_secret`.
pub async fn pairing_cancel(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<PairingPollRequest>,
) -> AppResult<StatusCode> {
    let _client_proto = crate::protocol::check_protocol_compat(&headers)?;
    let poll_raw = req.poll_secret.trim();
    if poll_raw.is_empty() {
        return Err(AppError::bad_request("MISSING_SESSION_TOKEN", "Pairing session token is missing."));
    }
    let poll_hash = hash_poll_secret(poll_raw);
    sqlx::query(
        "UPDATE pairing_requests SET status = 'EXPIRED' WHERE poll_secret_hash = $1 AND status = 'PENDING'",
    )
    .bind(&poll_hash)
    .execute(&state.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// RFC 8628 Step 2 — Billing PC polls with its private `poll_secret`.
/// When `APPROVED`, atomically updates the outlet's **permanent** `outlet_master_stations` row
/// (same `station_id` & `station_code`) and returns one-time credentials.
pub async fn pairing_poll(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<PairingPollRequest>,
) -> AppResult<Json<PairingPollResponse>> {
    let _client_proto = crate::protocol::check_protocol_compat(&headers)?;
    let ip = extract_client_ip(&headers);
    let poll_raw = req.poll_secret.trim();
    if poll_raw.is_empty() {
        return Err(AppError::bad_request("MISSING_SESSION_TOKEN", "Pairing session token is missing."));
    }
    let poll_hash = hash_poll_secret(poll_raw);
    let now = Utc::now();

    let mut tx = begin_admin_tx(&state.db).await?;
    type PollRow = (
        Uuid,
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<Uuid>,
        Option<Uuid>,
        Option<Uuid>,
        Option<bool>,
        Option<String>,
        DateTime<Utc>,
    );
    let row: Option<PollRow> = sqlx::query_as(
        r#"
        SELECT
          id, status::text, device_pubkey_b64, hardware_id_hash, hostname, os_info, app_version,
          approved_tenant_id, approved_outlet_id, approved_by_user_id, is_same_hardware, rejected_reason, expires_at
        FROM pairing_requests
        WHERE poll_secret_hash = $1
        FOR UPDATE
        "#,
    )
    .bind(&poll_hash)
    .fetch_optional(&mut *tx)
    .await?;

    let Some((
        req_id,
        status_text,
        pubkey_b64,
        hw_hash,
        hostname,
        os_info,
        app_version,
        approved_tenant_id,
        approved_outlet_id,
        approved_by_user_id,
        is_same_hw,
        rejected_reason,
        expires_at,
    )) = row
    else {
        return Err(AppError::not_found("PAIRING_NOT_FOUND", "Pairing session not found."));
    };

    if status_text == "CONSUMED" {
        return Err(AppError::conflict("PAIRING_ALREADY_CONSUMED", "Pairing session already completed."));
    }
    if status_text == "REJECTED" {
        tx.commit().await?;
        return Ok(Json(PairingPollResponse {
            status: "REJECTED",
            reason: rejected_reason.or_else(|| Some("Pairing was rejected from Rasava Cloud.".into())),
            station_id: None,
            station_code: None,
            display_name: None,
            station_token: None,
            server_ed25519_kid: None,
            server_ed25519_pubkey_b64: None,
            outlet: None,
            license: None,
            license_lease_jwt: None,
            server_time_utc: None,
        }));
    }
    if status_text == "EXPIRED" || expires_at <= now {
        if status_text != "EXPIRED" {
            sqlx::query("UPDATE pairing_requests SET status = 'EXPIRED' WHERE id = $1")
                .bind(req_id)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
        }
        return Ok(Json(PairingPollResponse {
            status: "EXPIRED",
            reason: Some("Pairing code expired. Generate a new code.".into()),
            station_id: None,
            station_code: None,
            display_name: None,
            station_token: None,
            server_ed25519_kid: None,
            server_ed25519_pubkey_b64: None,
            outlet: None,
            license: None,
            license_lease_jwt: None,
            server_time_utc: None,
        }));
    }
    if status_text == "PENDING" {
        tx.commit().await?;
        return Ok(Json(PairingPollResponse {
            status: "PENDING",
            reason: None,
            station_id: None,
            station_code: None,
            display_name: None,
            station_token: None,
            server_ed25519_kid: None,
            server_ed25519_pubkey_b64: None,
            outlet: None,
            license: None,
            license_lease_jwt: None,
            server_time_utc: None,
        }));
    }

    // APPROVED -> atomically activate/reconnect the outlet's PERMANENT Master Station identity!
    let (Some(tenant_id), Some(outlet_id)) = (approved_tenant_id, approved_outlet_id) else {
        return Err(AppError::internal("approved pairing request missing outlet_id"));
    };

    let _lic_lock: (Uuid,) = sqlx::query_as("SELECT id FROM outlet_licenses WHERE outlet_id = $1 FOR UPDATE")
        .bind(outlet_id)
        .fetch_one(&mut *tx)
        .await?;

    let station: (Uuid, String, String, String, Option<String>, Option<String>) = sqlx::query_as(
        r#"
        SELECT id, station_code, display_name, status::text, hardware_id_hash, last_hardware_id_hash
        FROM outlet_master_stations
        WHERE outlet_id = $1
        FOR UPDATE
        "#,
    )
    .bind(outlet_id)
    .fetch_one(&mut *tx)
    .await?;
    let (station_id, station_code, display_name, prev_status, curr_hw, last_hw) = station;

    // Guard against reusing an Ed25519 public key currently active on another outlet
    let conflict_key: Option<(Uuid,)> = sqlx::query_as(
        "SELECT id FROM outlet_master_stations WHERE device_pubkey_b64 = $1 AND status = 'ACTIVE' AND id <> $2",
    )
    .bind(&pubkey_b64)
    .bind(station_id)
    .fetch_optional(&mut *tx)
    .await?;
    if conflict_key.is_some() {
        return Err(AppError::conflict(
            "STATION_KEY_ALREADY_ACTIVE",
            "This PC's key is already linked to another outlet.",
        ));
    }

    let known_hw = curr_hw.or(last_hw);
    let same_hw = is_same_hw.unwrap_or_else(|| {
        known_hw.is_some() && hw_hash.is_some() && known_hw.as_deref() == hw_hash.as_deref()
    });
    let had_prior = known_hw.is_some() || prev_status != "UNPAIRED";
    let (event_type, reason) = if prev_status == "ACTIVE" || (had_prior && !same_hw) {
        ("REPLACED", "Replaced previous PC")
    } else if same_hw {
        ("LINKED", "Same PC re-linked")
    } else {
        ("LINKED", "Initial link")
    };

    sqlx::query(
        r#"
        UPDATE outlet_master_stations
        SET status = 'ACTIVE',
            device_pubkey_b64 = $2,
            hardware_id_hash = $3,
            last_hardware_id_hash = COALESCE($3, last_hardware_id_hash),
            hostname = $4,
            os_info = $5,
            app_version = $6,
            last_ip = $7,
            last_seen_at = now(),
            paired_at = now(),
            revoked_at = NULL,
            revoked_reason = NULL
        WHERE id = $1
        "#,
    )
    .bind(station_id)
    .bind(&pubkey_b64)
    .bind(hw_hash.as_deref())
    .bind(hostname.as_deref())
    .bind(os_info.as_deref())
    .bind(app_version.as_deref())
    .bind(ip.as_deref())
    .execute(&mut *tx)
    .await?;

    // Bump license_version when replacing an existing active PC so stale leases are invalidated
    if prev_status == "ACTIVE" {
        sqlx::query("UPDATE outlet_licenses SET license_version = license_version + 1 WHERE outlet_id = $1")
            .bind(outlet_id)
            .execute(&mut *tx)
            .await?;
    }

    let (station_token, token_hash) = generate_device_token();
    sqlx::query(
        r#"
        INSERT INTO master_station_tokens (station_id, token_hash, prev_token_hash, prev_token_grace_until, rotated_at)
        VALUES ($1, $2, NULL, NULL, now())
        ON CONFLICT (station_id) DO UPDATE SET
          token_hash = EXCLUDED.token_hash,
          prev_token_hash = NULL,
          prev_token_grace_until = NULL,
          rotated_at = now()
        "#,
    )
    .bind(station_id)
    .bind(&token_hash)
    .execute(&mut *tx)
    .await?;

    sqlx::query("UPDATE pairing_requests SET status = 'CONSUMED', consumed_at = now() WHERE id = $1")
        .bind(req_id)
        .execute(&mut *tx)
        .await?;

    record_station_event(
        &mut tx,
        tenant_id,
        outlet_id,
        station_id,
        event_type,
        hostname.as_deref(),
        hw_hash.as_deref(),
        ip.as_deref(),
        approved_by_user_id,
        Some("STATION"),
        Some(reason),
    )
    .await?;

    record_audit(
        &mut tx,
        Some(tenant_id),
        Some(outlet_id),
        approved_by_user_id,
        Some("STATION"),
        event_type,
        "master_station",
        Some(station_id),
        serde_json::json!({
            "station_code": station_code,
            "is_same_hardware": same_hw,
            "hostname": hostname,
        }),
        ip.as_deref(),
    )
    .await?;

    let outlet = load_outlet_snapshot(&mut tx, outlet_id).await?;
    let license = fetch_outlet_license(&mut tx, outlet_id).await?.into_summary(now);
    let lease_jwt = issue_signed_lease(
        &state.config,
        station_id,
        &station_code,
        tenant_id,
        outlet_id,
        &license,
        now,
    )?;

    tx.commit().await?;
    if prev_status == "ACTIVE" {
        state.notify_outlet(outlet_id, "STATION_REVOKED");
    }

    Ok(Json(PairingPollResponse {
        status: "APPROVED",
        reason: None,
        station_id: Some(station_id),
        station_code: Some(station_code),
        display_name: Some(display_name),
        station_token: Some(station_token),
        server_ed25519_kid: Some(state.config.license_signing_kid.clone()),
        server_ed25519_pubkey_b64: Some(state.config.license_public_key_b64.clone()),
        outlet: Some(outlet),
        license: Some(license),
        license_lease_jwt: Some(lease_jwt),
        server_time_utc: Some(now),
    }))
}

