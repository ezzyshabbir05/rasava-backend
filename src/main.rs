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
use axum::http::{header, HeaderName, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::Response;
use axum::routing::{delete, get, patch, post, put};
use axum::{Json, Router};
use crate::domain::lease::generate_ed25519_keypair_b64;
use crate::domain::new_id;
use std::env;
use std::sync::Arc;
use tower_http::cors::CorsLayer;
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::set_header::SetResponseHeaderLayer;
use tower_http::trace::TraceLayer;
use tracing::Instrument;
use tracing_subscriber::EnvFilter;

use crate::auth::generate_opaque_token;
use crate::config::AppConfig;
use crate::db::{create_pool, run_migrations};
use crate::state::AppState;

/// Preserves client `X-Request-Id` or assigns a UUIDv7, echoes it on every response,
/// and binds it to the structured tracing span for end-to-end Cloud <-> Terminal debugging.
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
    resp
}

async fn healthz() -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "status": "ok",
        "service": "rasava-api",
        "version": env!("CARGO_PKG_VERSION"),
        "protocol_version": protocol::PROTOCOL_VERSION,
        "min_protocol_version": protocol::MIN_SUPPORTED_PROTOCOL_VERSION,
        "capabilities": protocol::SERVER_CAPABILITIES,
    }))
}

async fn readyz(State(state): State<AppState>) -> (StatusCode, Json<serde_json::Value>) {
    match sqlx::query_scalar::<_, i32>("SELECT 1").fetch_one(&state.db).await {
        Ok(_) => (StatusCode::OK, Json(serde_json::json!({ "status": "ready" }))),
        Err(e) => {
            tracing::error!("readiness check failed: {e}");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({ "status": "db_unavailable" })),
            )
        }
    }
}

fn build_router(state: AppState) -> Router {
    let origins: Vec<HeaderValue> = state
        .config
        .cors_origins
        .iter()
        .filter_map(|o| HeaderValue::from_str(o).ok())
        .collect();

    let cors = CorsLayer::new()
        .allow_origin(origins)
        .allow_credentials(true)
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([
            header::AUTHORIZATION,
            header::CONTENT_TYPE,
            HeaderName::from_static("idempotency-key"),
        ]);

    let api_v1 = Router::new()
        // Auth
        .route("/auth/login", post(routes::auth::login))
        .route("/auth/refresh", post(routes::auth::refresh))
        .route("/auth/logout", post(routes::auth::logout))
        .route("/auth/logout-all", post(routes::auth::logout_all))
        .route("/auth/sessions", get(routes::auth::list_sessions))
        .route("/auth/sessions/{id}", delete(routes::auth::revoke_session))
        .route("/auth/change-password", post(routes::auth::change_password))
        .route("/auth/complete-account-setup", post(routes::auth::complete_account_setup))
        .route("/auth/me", get(routes::auth::me))
        // Public server time (used by clock-skewed billing PCs to diagnose PoP drift)
        .route("/time", get(routes::master_station::server_time))
        // Tenant owner outlets & single Master Billing Station (RFC 8628)
        .route("/outlets", get(routes::outlets::list_outlets).post(routes::outlets::create_outlet))
        .route("/outlets/{id}", patch(routes::outlets::update_outlet))
        .route("/outlets/{id}/license", get(routes::outlets_billing::get_outlet_license))
        .route("/outlets/{id}/readiness", get(routes::outlets::get_outlet_readiness))
        // Synced POS Operations, CRM & Audit Read Endpoints
        .route("/outlets/{id}/orders", get(routes::operations::list_orders))
        .route("/outlets/{id}/kots", get(routes::operations::list_kots))
        .route("/outlets/{id}/invoices", get(routes::operations::list_invoices))
        .route("/outlets/{id}/customers", get(routes::operations::list_customers))
        .route(
            "/outlets/{id}/customers/{customer_id}/ledger",
            get(routes::operations::list_customer_ledger),
        )
        .route("/outlets/{id}/reservations", get(routes::operations::list_reservations))
        .route("/outlets/{id}/waitlist", get(routes::operations::list_waitlist))
        .route("/outlets/{id}/audit-logs", get(routes::operations::list_outlet_audit_logs))
        .route("/outlets/{id}/reports/summary", get(routes::reports::get_sales_summary))
        .route("/outlets/{id}/reports/items", get(routes::reports::get_item_mix))
        .route("/outlets/{id}/reports/taxes", get(routes::reports::get_tax_report))
        .route("/outlets/{id}/reports/tenders", get(routes::reports::get_tender_breakdown))
        .route("/outlets/{id}/reports/shifts", get(routes::reports::get_shifts_report))
        .route("/outlets/{id}/reports/z-reports", get(routes::reports::get_z_reports))
        // Track 3: Head Office Consolidated Analytics, GSTR-1, Void/Loss, Peak Hours & Accounting Exports
        .route("/ho/reports/summary", get(routes::analytics::ho_reports_summary))
        .route("/ho/reports/audit-feed", get(routes::analytics::ho_audit_feed))
        .route("/outlets/{id}/reports/gstr1", get(routes::analytics::get_gstr1_report))
        .route("/outlets/{id}/reports/leakage", get(routes::analytics::get_leakage_report))
        .route("/outlets/{id}/reports/peak-hours", get(routes::analytics::get_peak_hours))
        .route("/outlets/{id}/reports/accounting-export", get(routes::analytics::get_accounting_export))
        // Track 2: Inventory, Recipes (BOM), Procurement & COGS
        .route(
            "/outlets/{id}/inventory/settings",
            get(routes::inventory::get_inventory_settings).put(routes::inventory::update_inventory_settings),
        )
        .route(
            "/outlets/{id}/inventory/items",
            get(routes::inventory::list_inventory_items).post(routes::inventory::upsert_inventory_item),
        )
        .route(
            "/outlets/{id}/inventory/items/{item_id}/adjust",
            post(routes::inventory::adjust_inventory_item_stock),
        )
        .route("/outlets/{id}/inventory/ledger", get(routes::inventory::list_stock_ledger))
        .route(
            "/outlets/{id}/inventory/recipes",
            get(routes::inventory::list_recipes).post(routes::inventory::upsert_recipe),
        )
        .route(
            "/outlets/{id}/inventory/production-batches",
            get(routes::inventory::list_production_batches).post(routes::inventory::create_production_batch),
        )
        .route(
            "/outlets/{id}/inventory/wastage",
            get(routes::inventory::list_wastage).post(routes::inventory::create_wastage),
        )
        .route(
            "/outlets/{id}/inventory/stock-counts",
            get(routes::inventory::list_stock_counts).post(routes::inventory::create_stock_count),
        )
        .route("/outlets/{id}/reports/avt-variance", get(routes::inventory::get_avt_variance_report))
        .route("/outlets/{id}/reports/cogs", get(routes::inventory::get_cogs_report))
        .route("/outlets/{id}/reports/stock-valuation", get(routes::inventory::get_stock_valuation))
        .route(
            "/procurement/suppliers",
            get(routes::procurement::list_suppliers).post(routes::procurement::upsert_supplier),
        )
        .route(
            "/outlets/{id}/procurement/purchase-orders",
            get(routes::procurement::list_purchase_orders).post(routes::procurement::create_purchase_order),
        )
        .route(
            "/outlets/{id}/procurement/purchase-orders/auto-suggest",
            post(routes::procurement::suggest_auto_pos),
        )
        .route(
            "/outlets/{id}/procurement/grns",
            get(routes::procurement::list_grns).post(routes::procurement::create_grn),
        )
        .route(
            "/outlets/{id}/procurement/returns",
            get(routes::procurement::list_purchase_returns).post(routes::procurement::create_purchase_return),
        )
        .route(
            "/outlets/{id}/procurement/payments",
            get(routes::procurement::list_supplier_payments).post(routes::procurement::create_supplier_payment),
        )
        .route(
            "/outlets/{id}/procurement/indents",
            get(routes::procurement::list_indents).post(routes::procurement::create_indent),
        )
        .route(
            "/outlets/{id}/procurement/transfers",
            get(routes::procurement::list_transfers).post(routes::procurement::dispatch_transfer),
        )
        .route(
            "/outlets/{id}/procurement/transfers/{transfer_id}/receive",
            post(routes::procurement::receive_transfer),
        )
        .route("/receipts/{id}", get(routes::outlets_billing::get_receipt))
        .route(
            "/outlets/{id}/master-station",
            get(routes::master_station::get_outlet_station),
        )
        .route(
            "/outlets/{id}/master-station/revoke",
            post(routes::master_station::revoke_outlet_station),
        )
        .route("/pairing-requests/lookup", post(routes::master_station::lookup_pairing_code))
        .route("/pairing-requests/approve", post(routes::master_station::approve_pairing_code))
        .route("/pairing-requests/reject", post(routes::master_station::reject_pairing_code))
        // Master Billing Station API (RFC 8628 + Ed25519 PoP)
        .route("/master-station/pairing/init", post(routes::master_station::pairing_init))
        .route("/master-station/pairing/poll", post(routes::master_station::pairing_poll))
        .route("/master-station/pairing/cancel", post(routes::master_station::pairing_cancel))
        .route("/master-station/heartbeat", post(routes::master_station::heartbeat))
        .route("/master-station/events", get(routes::master_station::station_events))
        .route("/master-station/sync/pull", get(routes::outlet_config::device_sync_pull))
        .route("/master-station/sync/push", post(routes::pos_sync::sync_push))
        .route("/master-station/menu/availability", post(routes::catalog::device_set_item_availability))
        .route("/master-station/unlink", post(routes::master_station::unlink_self))
        // Outlet-Owned Menu, Variations, Add-ons, Combos & Floorplan
        .route("/outlets/{id}/complete-setup", post(routes::outlets::complete_outlet_setup))
        .route("/outlets/{id}/menu", get(routes::catalog::get_outlet_menu))
        .route(
            "/outlets/{id}/menu/visibility",
            axum::routing::put(routes::catalog::set_outlet_menu_visibility),
        )
        .route(
            "/outlets/{id}/categories",
            post(routes::catalog::create_category),
        )
        .route(
            "/categories/{id}",
            patch(routes::catalog::update_category).delete(routes::catalog::delete_category),
        )
        .route(
            "/outlets/{id}/kitchen-stations",
            get(routes::outlet_config::list_kitchen_stations),
        )
        .route(
            "/outlets/{id}/addon-items/{addon_id}/availability",
            axum::routing::put(routes::catalog_addons::set_addon_item_availability),
        )
        .route(
            "/outlets/{id}/variations/{variation_id}/availability",
            axum::routing::put(routes::catalog_addons::set_variation_availability),
        )
        .route("/outlets/{id}/items", post(routes::catalog::create_item))
        .route(
            "/items/{id}",
            patch(routes::catalog::update_item).delete(routes::catalog::delete_item),
        )
        .route(
            "/items/{id}/duplicate",
            post(routes::catalog::duplicate_item),
        )
        .route(
            "/outlets/{id}/items/{item_id}/availability",
            axum::routing::put(routes::catalog::set_item_availability),
        )
        .route(
            "/outlets/{id}/items/{item_id}/prices",
            axum::routing::put(routes::catalog::replace_item_price_overrides),
        )
        .route("/outlets/{id}/staff", get(routes::staff_rbac::list_outlet_staff))
        .route(
            "/outlets/{id}/channels",
            get(routes::outlet_config::get_outlet_channels)
                .put(routes::outlet_config::update_outlet_channels),
        )
        .route(
            "/outlets/{id}/payment-methods",
            get(routes::outlet_config::get_outlet_payment_methods)
                .put(routes::outlet_config::update_outlet_payment_methods),
        )
        .route("/outlets/{id}/floorplan", get(routes::floorplan::get_floorplan))
        .route("/outlets/{id}/sections", post(routes::floorplan::create_section))
        .route(
            "/sections/{id}",
            patch(routes::floorplan::update_section).delete(routes::floorplan::delete_section),
        )
        .route(
            "/sections/{id}/tables-active",
            post(routes::floorplan::set_section_tables_active),
        )
        .route("/outlets/{id}/tables", post(routes::floorplan::create_table))
        .route("/outlets/{id}/tables/bulk", post(routes::floorplan::bulk_create_tables))
        .route(
            "/outlets/{id}/tables/reorder",
            put(routes::floorplan::reorder_tables),
        )
        .route(
            "/tables/{id}",
            patch(routes::floorplan::update_table).delete(routes::floorplan::delete_table),
        )
        // Outlet Billing Settings, Permissions, Roles & Staff
        .route(
            "/outlets/{id}/settings",
            get(routes::outlet_config::get_outlet_settings)
                .put(routes::outlet_config::update_outlet_settings),
        )
        .route("/permissions", get(routes::staff_rbac::list_permissions))
        .route(
            "/roles",
            get(routes::staff_rbac::list_roles).post(routes::staff_rbac::create_role),
        )
        .route(
            "/roles/{id}",
            patch(routes::staff_rbac::update_role).delete(routes::staff_rbac::delete_role),
        )
        .route("/config/rules", get(routes::config::get_public_rules))
        .route(
            "/staff",
            get(routes::staff_rbac::list_staff).post(routes::staff_rbac::create_staff),
        )
        .route(
            "/staff/{id}",
            patch(routes::staff_rbac::update_staff).delete(routes::staff_rbac::delete_staff),
        );

    Router::new()
        .route("/healthz", get(healthz))
        .route("/readyz", get(readyz))
        .nest("/api/v1", api_v1)
        .layer(RequestBodyLimitLayer::new(1024 * 1024)) // 1 MB max body
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_FRAME_OPTIONS,
            HeaderValue::from_static("DENY"),
        ))
        .layer(cors)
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
        let jwt_secret = generate_opaque_token();
        println!("# Generated secrets for Rasava Core API — keep PRIVATE keys secret!");
        println!("JWT_SECRET={jwt_secret}");
        println!("LICENSE_SIGNING_KID=rasava-ed25519-v1");
        println!("LICENSE_SIGNING_KEY_B64={priv_b64}");
        println!("# Public key (embedded later in Electron Client PC):");
        println!("LICENSE_PUBLIC_KEY_B64={pub_b64}");
        return Ok(());
    }
    if args.get(1).map(String::as_str) == Some("hash-password") {
        let pw = args
            .get(2)
            .ok_or_else(|| anyhow::anyhow!("usage: rasava-api hash-password <password>"))?;
        let hash = crate::auth::hash_password(pw).map_err(|e| anyhow::anyhow!(e.message))?;
        println!("{hash}");
        return Ok(());
    }

    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info,rasava_api=info")),
        )
        .init();

    let config = Arc::new(AppConfig::from_env()?);
    let pool = create_pool(&config.database_url).await?;
    run_migrations(&pool).await?;

    let loaded_rules = services::rules::PlatformRulesSnapshot::load_from_db(&pool).await
        .map_err(|e| anyhow::anyhow!("Failed to load platform rules: {}", e.message))?;
    let (outlet_events, _) = tokio::sync::broadcast::channel(256);
    let state = AppState {
        db: pool,
        config: config.clone(),
        outlet_events,
        rules: Arc::new(tokio::sync::RwLock::new(loaded_rules)),
    };

    // Daily hygiene job: prune expired idempotency keys, old rate-limit logs & revoked sessions
    let cleanup_db = state.db.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(6 * 3600));
        loop {
            interval.tick().await;
            let _ = sqlx::query("DELETE FROM idempotency_keys WHERE expires_at < now()")
                .execute(&cleanup_db)
                .await;
            let _ = sqlx::query("DELETE FROM pairing_attempts WHERE created_at < now() - interval '30 days'")
                .execute(&cleanup_db)
                .await;
            let _ = sqlx::query("DELETE FROM pairing_requests WHERE expires_at < now() - interval '1 day'")
                .execute(&cleanup_db)
                .await;
            let _ = sqlx::query("DELETE FROM auth_attempts WHERE created_at < now() - interval '30 days'")
                .execute(&cleanup_db)
                .await;
            let _ = sqlx::query("DELETE FROM user_sessions WHERE (expires_at < now() - interval '30 days') OR (revoked_at < now() - interval '30 days')")
                .execute(&cleanup_db)
                .await;
        }
    });

    let app = build_router(state);
    let listener = tokio::net::TcpListener::bind(config.bind_addr).await?;
    tracing::info!(
        "rasava-api listening on {} (public URL: {})",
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
        if let Ok(mut sig) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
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
