use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::IntoResponse;
use axum::Json;
use chrono::{Duration as ChronoDuration, Utc};
use std::convert::Infallible;
use std::time::Duration;

use super::{
    clean_opt, evaluate_app_update, load_outlet_snapshot, verify_station_pop,
    HeartbeatRequest, HeartbeatResponse, HeartbeatSyncCursors, TOKEN_GRACE_MINUTES,
    TOKEN_ROTATE_DAYS,
};
use crate::auth::{extract_client_ip, generate_device_token, StationAuth};
use crate::db::{begin_admin_tx, record_audit};
use crate::error::AppResult;
use crate::services::licensing::{fetch_outlet_license, issue_signed_lease};
use crate::services::station_ops::record_station_event;
use crate::state::AppState;

pub async fn heartbeat(
    State(state): State<AppState>,
    headers: HeaderMap,
    station: StationAuth,
    Json(req): Json<HeartbeatRequest>,
) -> AppResult<Json<HeartbeatResponse>> {
    let ip = extract_client_ip(&headers);
    let now = Utc::now();
    let compat = crate::protocol::check_protocol_compat(&headers)?;
    verify_station_pop(&headers, station.station_id, &station.pubkey_b64, now.timestamp())?;
    station.require_active()?;

    let reported_app_version = clean_opt(
        req.app_version
            .as_deref()
            .or(compat.client_app_version.as_deref()),
        40,
    );

    let mut tx = begin_admin_tx(&state.db).await?;
    sqlx::query(
        r#"
        UPDATE outlet_master_stations
        SET last_seen_at = now(),
            last_ip = COALESCE($2, last_ip),
            app_version = COALESCE($3, app_version),
            os_info = COALESCE($4, os_info),
            hostname = COALESCE($5, hostname),
            protocol_version = $6,
            last_compat_status = $7
        WHERE id = $1
        "#,
    )
    .bind(station.station_id)
    .bind(ip.as_deref())
    .bind(reported_app_version.as_deref())
    .bind(clean_opt(req.os_info.as_deref(), 120))
    .bind(clean_opt(req.hostname.as_deref(), 80))
    .bind(compat.client_proto as i32)
    .bind(if compat.server_is_older { "SERVER_OLDER" } else { "COMPATIBLE" })
    .execute(&mut *tx)
    .await?;

    let needs_rotation = station.used_previous_token
        || (now - station.rotated_at) >= ChronoDuration::days(TOKEN_ROTATE_DAYS);
    let new_station_token = if needs_rotation {
        let (raw, new_hash) = generate_device_token();
        let grace_until = now + ChronoDuration::minutes(TOKEN_GRACE_MINUTES);
        sqlx::query(
            r#"
            UPDATE master_station_tokens
            SET prev_token_hash = token_hash,
                prev_token_grace_until = $3,
                token_hash = $2,
                rotated_at = now()
            WHERE station_id = $1
            "#,
        )
        .bind(station.station_id)
        .bind(&new_hash)
        .bind(grace_until)
        .execute(&mut *tx)
        .await?;
        Some(raw)
    } else {
        None
    };

    let outlet = load_outlet_snapshot(&mut tx, station.outlet_id).await?;
    let license = fetch_outlet_license(&mut tx, station.outlet_id).await?.into_summary(now);
    let cursor_row: Option<(i64, i64, i64, i64, i64)> = sqlx::query_as(
        "SELECT settings_version, staff_version, catalog_version, tables_version, inventory_version FROM outlet_sync_cursors WHERE outlet_id = $1",
    )
    .bind(station.outlet_id)
    .fetch_optional(&mut *tx)
    .await?;
    let sync_cursors = match cursor_row {
        Some((s, st, c, t, inv)) => HeartbeatSyncCursors {
            settings_version: s,
            staff_version: st,
            catalog_version: c,
            tables_version: t,
            inventory_version: inv,
        },
        None => HeartbeatSyncCursors {
            settings_version: 0,
            staff_version: 0,
            catalog_version: 0,
            tables_version: 0,
            inventory_version: 0,
        },
    };
    let lease_jwt = issue_signed_lease(
        &state.config,
        station.station_id,
        &station.station_code,
        station.tenant_id,
        station.outlet_id,
        &license,
        now,
    )?;
    tx.commit().await?;

    let app_update = evaluate_app_update(
        reported_app_version.as_deref(),
        &state.config.min_pos_app_version,
        &state.config.latest_pos_app_version,
        Some(&state.config.pos_download_url),
    );

    Ok(Json(HeartbeatResponse {
        station_id: station.station_id,
        station_code: station.station_code,
        station_status: station.status,
        outlet,
        license,
        license_lease_jwt: lease_jwt,
        server_time_utc: now,
        protocol_version: crate::protocol::PROTOCOL_VERSION,
        min_protocol_version: crate::protocol::MIN_SUPPORTED_PROTOCOL_VERSION,
        capabilities: crate::protocol::capabilities_vec(),
        app_update,
        sync_cursors,
        new_station_token,
    }))
}

pub async fn unlink_self(
    State(state): State<AppState>,
    headers: HeaderMap,
    station: StationAuth,
) -> AppResult<StatusCode> {
    let now = Utc::now();
    let _compat = crate::protocol::check_protocol_compat(&headers)?;
    verify_station_pop(&headers, station.station_id, &station.pubkey_b64, now.timestamp())?;

    let ip = extract_client_ip(&headers);
    let mut tx = begin_admin_tx(&state.db).await?;
    let hw_host: Option<(Option<String>, Option<String>)> = sqlx::query_as(
        r#"
        UPDATE outlet_master_stations
        SET status = 'UNPAIRED',
            hardware_id_hash = NULL,
            device_pubkey_b64 = NULL
        WHERE id = $1 AND status = 'ACTIVE'
        RETURNING hardware_id_hash, hostname
        "#,
    )
    .bind(station.station_id)
    .fetch_optional(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM master_station_tokens WHERE station_id = $1")
        .bind(station.station_id)
        .execute(&mut *tx)
        .await?;

    if let Some((hw, host)) = hw_host {
        record_station_event(
            &mut tx,
            station.tenant_id,
            station.outlet_id,
            station.station_id,
            "UNLINKED",
            host.as_deref(),
            hw.as_deref(),
            ip.as_deref(),
            None,
            Some("STATION"),
            Some("Self-unlinked by billing PC"),
        )
        .await?;
    }
    record_audit(
        &mut tx,
        Some(station.tenant_id),
        Some(station.outlet_id),
        None,
        Some("STATION"),
        "STATION_SELF_UNLINK",
        "master_station",
        Some(station.station_id),
        serde_json::json!({ "station_code": station.station_code }),
        ip.as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(station.outlet_id, "STATION_REVOKED");
    Ok(StatusCode::NO_CONTENT)
}

pub async fn station_events(
    State(state): State<AppState>,
    headers: HeaderMap,
    station: StationAuth,
) -> AppResult<impl IntoResponse> {
    let now = Utc::now();
    let _client_proto = crate::protocol::check_protocol_compat(&headers)?;
    verify_station_pop(&headers, station.station_id, &station.pubkey_b64, now.timestamp())?;
    station.require_active()?;

    let outlet_id = station.outlet_id;
    let rx = state.outlet_events.subscribe();

    let stream = futures_util::stream::unfold(
        (rx, false),
        move |(mut rx, sent_hello)| async move {
            if !sent_hello {
                let hello = serde_json::json!({
                    "type": "CONNECTED",
                    "outlet_id": outlet_id,
                    "ts": Utc::now().timestamp(),
                });
                return Some((Ok::<Event, Infallible>(Event::default().data(hello.to_string())), (rx, true)));
            }
            loop {
                match rx.recv().await {
                    Ok(ev) if ev.outlet_id == outlet_id => {
                        let payload = serde_json::json!({
                            "type": ev.event_type,
                            "outlet_id": ev.outlet_id,
                            "ts": ev.ts,
                        });
                        return Some((Ok::<Event, Infallible>(Event::default().data(payload.to_string())), (rx, true)));
                    }
                    Ok(_) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        let resync = serde_json::json!({
                            "type": "RESYNC",
                            "outlet_id": outlet_id,
                            "ts": Utc::now().timestamp(),
                        });
                        return Some((Ok::<Event, Infallible>(Event::default().data(resync.to_string())), (rx, true)));
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => return None,
                }
            }
        },
    );

    let sse = Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(20))
            .text("ping"),
    );
    Ok(([("cache-control", "no-cache"), ("x-accel-buffering", "no")], sse))
}

// =====================================================================
// Web Dashboard Endpoints (Owner/Manager + Platform Admin)
// =====================================================================

