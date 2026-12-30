mod auth;
mod config;
mod db;
mod domain;
mod error;
mod protocol;
mod routes;
mod services;
mod state;

use anyhow::Result;
use axum::extract::{Request, State};
use axum::http::{header, HeaderName, HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::routing::{get, post};
use axum::{Json, Router};
use sqlx::postgres::PgListener;
use std::env;
use std::sync::Arc;
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::set_header::SetResponseHeaderLayer;
use tower_http::trace::TraceLayer;
use tracing::Instrument;
use tracing_subscriber::EnvFilter;
use uuid::Uuid;

use crate::config::AppConfig;
use crate::db::{create_pool, latest_schema_version, run_migrations};
use crate::domain::lease::generate_ed25519_keypair_b64;
use crate::domain::new_id;
use crate::state::{AppState, OutletEvent};

async fn request_id_middleware(mut req: Request, next: Next) -> Response {
    let req_id = req
        .headers()
        .get(protocol::REQUEST_ID_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .map(str::to_string)
        .unwrap_or_else(|| new_id().to_string());
    if let Ok(hv) = HeaderValue::from_str(&req_id) {
        req.headers_mut()
            .insert(HeaderName::from_static("x-request-id"), hv);
    }
    let method = req.method().clone();
    let uri = req.uri().path().to_string();
    let span = tracing::info_span!("http_req", request_id = %req_id, %method, path = %uri);
    let mut resp = next.run(req).instrument(span).await;
    if let Ok(hv) = HeaderValue::from_str(&req_id) {
        resp.headers_mut()
            .insert(HeaderName::from_static("x-request-id"), hv);
    }
    resp.headers_mut().insert(
        HeaderName::from_static(protocol::PROTOCOL_HEADER),
        HeaderValue::from_static("1"),
    );
    resp.headers_mut().insert(
        HeaderName::from_static(protocol::MIN_PROTOCOL_HEADER),
        HeaderValue::from_static("1"),
    );
    if let Ok(hv) = HeaderValue::from_str(env!("CARGO_PKG_VERSION")) {
        resp.headers_mut()
            .insert(HeaderName::from_static(protocol::API_VERSION_HEADER), hv);
    }
    resp
}

async fn healthz(State(state): State<AppState>) -> Json<serde_json::Value> {
    let schema_ver = latest_schema_version(&state.db).await;
    Json(serde_json::json!({
        "status": "ok",
        "service": "rasava-station-api",
        "version": env!("CARGO_PKG_VERSION"),
        "build_sha": option_env!("RASAVA_BUILD_SHA"),
        "db_schema_version": schema_ver,
        "protocol_version": protocol::PROTOCOL_VERSION,
        "min_protocol_version": protocol::MIN_SUPPORTED_PROTOCOL_VERSION,
        "capabilities": protocol::SERVER_CAPABILITIES,
    }))
}

async fn version_info(State(state): State<AppState>) -> Json<serde_json::Value> {
    let schema_ver = latest_schema_version(&state.db).await;
    Json(serde_json::json!({
        "service": "rasava-station-api",
        "api_version": env!("CARGO_PKG_VERSION"),
        "build_sha": option_env!("RASAVA_BUILD_SHA"),
        "db_schema_version": schema_ver,
        "protocol_version": protocol::PROTOCOL_VERSION,
        "min_protocol_version": protocol::MIN_SUPPORTED_PROTOCOL_VERSION,
        "capabilities": protocol::SERVER_CAPABILITIES,
        "pos": {
            "min_app_version": state.config.min_pos_app_version,
            "latest_app_version": state.config.latest_pos_app_version,
            "download_url": state.config.pos_download_url,
        },
        "ed25519_keys": build_public_keys_list(&state.config),
    }))
}

fn build_public_keys_list(cfg: &AppConfig) -> Vec<serde_json::Value> {
    let mut keys = vec![serde_json::json!({
        "kid": cfg.license_signing_kid,
        "pubkey_b64": cfg.license_public_key_b64,
        "active": true,
    })];
    if let (Some(prev_kid), Some(prev_pub)) = (
        cfg.license_prev_signing_kid.as_deref(),
        cfg.license_prev_public_key_b64.as_deref(),
    ) {
        keys.push(serde_json::json!({
            "kid": prev_kid,
            "pubkey_b64": prev_pub,
            "active": false,
        }));
    }
    keys
}

async fn readyz(State(state): State<AppState>) -> (StatusCode, Json<serde_json::Value>) {
    match sqlx::query_scalar::<_, i32>("SELECT 1")
        .fetch_one(&state.db)
        .await
    {
        Ok(_) => (
            StatusCode::OK,
            Json(serde_json::json!({ "status": "ready" })),
        ),
        Err(e) => {
            tracing::error!("readiness check failed: {e}");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({ "status": "db_unavailable" })),
            )
        }
    }
}

/// Parses a PostgreSQL `NOTIFY outlet_events` JSON payload into an `OutletEvent`.
fn parse_pg_outlet_event(payload: &str) -> Option<OutletEvent> {
    let v: serde_json::Value = serde_json::from_str(payload).ok()?;
    let outlet_id = Uuid::parse_str(v.get("outlet_id")?.as_str()?).ok()?;
    let event_type: &'static str = match v.get("event_type")?.as_str()? {
        "CATALOG_UPDATED" => "CATALOG_UPDATED",
        "SETTINGS_UPDATED" => "SETTINGS_UPDATED",
        "STAFF_UPDATED" => "STAFF_UPDATED",
        "TABLES_UPDATED" => "TABLES_UPDATED",
        "INVENTORY_UPDATED" => "INVENTORY_UPDATED",
        "OUTLET_UPDATED" => "OUTLET_UPDATED",
        "LICENSE_UPDATED" => "LICENSE_UPDATED",
        "STATION_REVOKED" => "STATION_REVOKED",
        "RESYNC" => "RESYNC",
        _ => return None,
    };
    let ts = v
        .get("ts")
        .and_then(|t| t.as_i64())
        .unwrap_or_else(|| chrono::Utc::now().timestamp());
    Some(OutletEvent {
        outlet_id,
        event_type,
        ts,
    })
}

/// Bridges direct Next.js PostgreSQL mutations (`SELECT notify_outlet_event(...)` or `RULES_UPDATED`)
/// into the in-process broadcast channel & live rules cache — zero periodic polling.
async fn spawn_pg_event_listener(
    db: sqlx::PgPool,
    tx: tokio::sync::broadcast::Sender<OutletEvent>,
    rules: Arc<tokio::sync::RwLock<services::rules::PlatformRulesSnapshot>>,
) {
    loop {
        match PgListener::connect_with(&db).await {
            Ok(mut listener) => {
                if let Err(e) = listener.listen("outlet_events").await {
                    tracing::warn!("failed to LISTEN outlet_events: {e}");
                    tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                    continue;
                }
                tracing::info!("PostgreSQL LISTEN outlet_events active");
                loop {
                    match listener.recv().await {
                        Ok(notif) => {
                            let payload = notif.payload();
                            if payload.contains("\"RULES_UPDATED\"") {
                                match services::rules::PlatformRulesSnapshot::load_from_db(&db).await {
                                    Ok(fresh) => {
                                        let mut guard = rules.write().await;
                                        *guard = fresh;
                                        tracing::info!("refreshed platform rules via NOTIFY");
                                    }
                                    Err(e) => tracing::warn!("event-driven rules refresh failed: {}", e.message),
                                }
                                continue;
                            }
                            if let Some(ev) = parse_pg_outlet_event(payload) {
                                let _ = tx.send(ev);
                            } else {
                                tracing::debug!("ignored outlet_events payload: {}", payload);
                            }
                        }
                        Err(e) => {
                            tracing::warn!("LISTEN outlet_events dropped: {e}; reconnecting...");
                            break;
                        }
                    }
                }
            }
            Err(e) => {
                tracing::warn!("could not connect PgListener: {e}; retrying in 3s");
            }
        }
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
    }
}

fn build_router(state: AppState) -> Router {
    let api_v1 = Router::new()
        .route("/time", get(routes::master_station::server_time))
        .route("/version", get(version_info))
        // Master Billing Station API (RFC 8628 + Ed25519 PoP)
        .route(
            "/master-station/pairing/init",
            post(routes::master_station::pairing_init),
        )
        .route(
            "/master-station/pairing/poll",
            post(routes::master_station::pairing_poll),
        )
        .route(
            "/master-station/pairing/cancel",
            post(routes::master_station::pairing_cancel),
        )
        .route(
            "/master-station/heartbeat",
            post(routes::master_station::heartbeat),
        )
        .route(
            "/master-station/events",
            get(routes::master_station::station_events),
        )
        .route(
            "/master-station/sync/pull",
            get(routes::sync_pull::device_sync_pull),
        )
        .route(
            "/master-station/sync/push",
            post(routes::pos_sync::sync_push),
        )
        .route(
            "/master-station/menu/availability",
            post(routes::device_catalog::device_set_item_availability),
        )
        .route(
            "/master-station/unlink",
            post(routes::master_station::unlink_self),
        );

    Router::new()
        .route("/healthz", get(healthz))
        .route("/readyz", get(readyz))
        .nest("/api/v1", api_v1)
        .layer(RequestBodyLimitLayer::new(1024 * 1024))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_FRAME_OPTIONS,
            HeaderValue::from_static("DENY"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=31536000; includeSubDomains"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::REFERRER_POLICY,
            HeaderValue::from_static("strict-origin-when-cross-origin"),
        ))
        .layer(middleware::from_fn(request_id_middleware))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

#[tokio::main]
async fn main() -> Result<()> {
    let _ = dotenvy::dotenv();

    let args: Vec<String> = env::args().collect();
    if args.get(1).map(String::as_str) == Some("keygen") {
        let (priv_b64, pub_b64) = generate_ed25519_keypair_b64();
        println!("# Generated Ed25519 license signing keypair — keep PRIVATE key secret!");
        println!("LICENSE_SIGNING_KID=rasava-ed25519-v1");
        println!("LICENSE_SIGNING_KEY_B64={priv_b64}");
        println!("# Public key (embedded in POS Desktop):");
        println!("LICENSE_PUBLIC_KEY_B64={pub_b64}");
        return Ok(());
    }
    if args.get(1).map(String::as_str) == Some("migrate") {
        let database_url = env::var("DATABASE_URL")
            .map_err(|_| anyhow::anyhow!("DATABASE_URL is required for `rasava-api migrate`"))?;
        let pool = create_pool(&database_url).await?;
        run_migrations(&pool, false).await?;
        let ver = latest_schema_version(&pool).await;
        println!("Migrations applied cleanly. Latest schema version: {ver:?}");
        return Ok(());
    }

    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("info,rasava_api=info")),
        )
        .init();

    let config = Arc::new(AppConfig::from_env()?);
    let pool = create_pool(&config.database_url).await?;
    if config.allow_migrate_on_boot {
        run_migrations(&pool, true).await?;
    }

    let loaded_rules = services::rules::PlatformRulesSnapshot::load_from_db(&pool)
        .await
        .map_err(|e| anyhow::anyhow!("Failed to load platform rules: {}", e.message))?;
    let (outlet_events, _) = tokio::sync::broadcast::channel(256);
    let state = AppState {
        db: pool.clone(),
        config: config.clone(),
        outlet_events: outlet_events.clone(),
        rules: Arc::new(tokio::sync::RwLock::new(loaded_rules)),
    };

    let rules_cache = state.rules.clone();
    tokio::spawn(spawn_pg_event_listener(pool.clone(), outlet_events, rules_cache));

    // Periodic hygiene for pairing rate limits & expired sessions
    let cleanup_db = state.db.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(6 * 3600));
        loop {
            interval.tick().await;
            let _ = sqlx::query(
                "DELETE FROM pairing_attempts WHERE created_at < now() - interval '30 days'",
            )
            .execute(&cleanup_db)
            .await;
            let _ = sqlx::query(
                "DELETE FROM pairing_requests WHERE expires_at < now() - interval '1 day'",
            )
            .execute(&cleanup_db)
            .await;
            let _ = sqlx::query("DELETE FROM auth_sessions WHERE expires_at < now()")
                .execute(&cleanup_db)
                .await;
            let _ = sqlx::query("DELETE FROM auth_verifications WHERE expires_at < now()")
                .execute(&cleanup_db)
                .await;
        }
    });

    let app = build_router(state);
    let listener = tokio::net::TcpListener::bind(config.bind_addr).await?;
    tracing::info!(
        "rasava-station-api listening on {} (public URL: {})",
        config.bind_addr,
        config.public_api_url
    );

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("graceful shutdown signal received");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_pg_outlet_events_and_rejects_unknown() {
        let oid = new_id();
        let raw = format!(
            r#"{{"outlet_id":"{oid}","event_type":"CATALOG_UPDATED","ts":1800000000}}"#
        );
        let ev = parse_pg_outlet_event(&raw).unwrap();
        assert_eq!(ev.outlet_id, oid);
        assert_eq!(ev.event_type, "CATALOG_UPDATED");
        assert_eq!(ev.ts, 1800000000);

        let unknown = format!(r#"{{"outlet_id":"{oid}","event_type":"BOGUS","ts":1}}"#);
        assert!(parse_pg_outlet_event(&unknown).is_none());
        assert!(parse_pg_outlet_event("not-json").is_none());
    }
}
