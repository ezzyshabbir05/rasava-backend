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
use tracing_subscriber::EnvFilter;

use crate::auth::{generate_opaque_token, hash_password};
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
    let _enter = span.enter();
    let mut resp = next.run(req).await;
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

async fn bootstrap_super_admin(state: &AppState) -> Result<()> {
    let (Some(email), Some(password)) = (
        state.config.bootstrap_admin_email.as_deref(),
        state.config.bootstrap_admin_password.as_deref(),
    ) else {
        return Ok(());
    };

    let existing: Option<(uuid::Uuid,)> = sqlx::query_as("SELECT id FROM users WHERE email = $1")
        .bind(email)
        .fetch_optional(&state.db)
        .await?;
    if existing.is_some() {
        return Ok(());
    }

    let hash = hash_password(password).map_err(|e| anyhow::anyhow!(e.message))?;
    sqlx::query(
        "INSERT INTO users (id, tenant_id, email, full_name, password_hash, role, is_active) VALUES ($1, NULL, $2, $3, $4, 'SUPER_ADMIN', TRUE)",
    )
    .bind(new_id())
    .bind(email)
    .bind(&state.config.bootstrap_admin_name)
    .bind(hash)
    .execute(&state.db)
    .await?;

    tracing::info!("bootstrapped initial SUPER_ADMIN account: {email}");
    Ok(())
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
        // Public plans & server time (used by clock-skewed billing PCs to diagnose PoP drift)
        .route("/plans", get(routes::plans::list_plans))
        .route("/time", get(routes::master_station::server_time))
        // Tenant owner outlets & single Master Billing Station (RFC 8628)
        .route("/outlets", get(routes::outlets::list_outlets).post(routes::outlets::create_outlet))
        .route("/outlets/{id}", patch(routes::outlets::update_outlet))
        .route("/outlets/{id}/license", get(routes::outlets_billing::get_outlet_license))
        .route("/outlets/{id}/readiness", get(routes::outlets::get_outlet_readiness))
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
            "/outlets/{id}/inventory/materials",
            get(routes::inventory::list_raw_materials).post(routes::inventory::upsert_raw_material),
        )
        .route(
            "/outlets/{id}/inventory/materials/{mat_id}/adjust",
            post(routes::inventory::adjust_raw_material_stock),
        )
        .route("/outlets/{id}/inventory/movements", get(routes::inventory::list_stock_movements))
        .route(
            "/outlets/{id}/inventory/recipes",
            get(routes::inventory::list_recipes).post(routes::inventory::upsert_recipe),
        )
        .route(
            "/outlets/{id}/inventory/wastage",
            get(routes::inventory::list_wastage).post(routes::inventory::create_wastage),
        )
        .route(
            "/outlets/{id}/inventory/stock-counts",
            get(routes::inventory::list_stock_counts).post(routes::inventory::create_stock_count),
        )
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
            "/outlets/{id}/procurement/grns",
            get(routes::procurement::list_grns).post(routes::procurement::create_grn),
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
        .route(
            "/outlets/{id}/clone-from/{source_id}",
            post(routes::outlets::clone_outlet),
        )
        .route("/outlets/{id}/menu", get(routes::catalog::get_outlet_menu))
        .route(
            "/outlets/{id}/menu/copy-from/{source_id}",
            post(routes::catalog::copy_menu_from_outlet),
        )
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
            "/outlets/{id}/sections/reorder",
            put(routes::floorplan::reorder_sections),
        )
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
            "/outlets/{id}/tables/bulk-action",
            post(routes::floorplan::bulk_table_action),
        )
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
        .route("/roles/reorder", put(routes::staff_rbac::reorder_roles))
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
        )
        // Super-Admin Panel
        .route("/admin/overview", get(routes::admin::overview))
        .route("/admin/restaurants", post(routes::admin::create_restaurant))
        .route("/admin/tenants", get(routes::admin::list_tenants))
        .route("/admin/outlets", get(routes::admin::list_outlets))
        .route("/admin/outlets/bulk-license", post(routes::admin_licenses::bulk_license))
        .route("/admin/outlets/{id}", get(routes::admin::get_outlet_detail))
        .route("/admin/outlets/{id}/compliance", patch(routes::admin::update_outlet_compliance))
        .route("/admin/outlets/{id}/license/activate", post(routes::admin_licenses::activate_license))
        .route("/admin/outlets/{id}/license/renew", post(routes::admin_licenses::renew_license))
        .route("/admin/outlets/{id}/license/extend", post(routes::admin_licenses::extend_license_days))
        .route("/admin/outlets/{id}/license/suspend", post(routes::admin_licenses::suspend_license))
        .route("/admin/outlets/{id}/license/reactivate", post(routes::admin_licenses::reactivate_license))
        .route("/admin/outlets/{id}/master-station", get(routes::master_station::admin_get_station))
        .route("/admin/outlets/{id}/master-station/approve", post(routes::master_station::admin_approve_pairing))
        .route("/admin/outlets/{id}/master-station/revoke", post(routes::master_station::admin_revoke_station))
        .route("/admin/outlets/{id}/reports/summary", get(routes::reports::admin_get_sales_summary))
        .route("/admin/pairing-requests/lookup", post(routes::master_station::admin_lookup_pairing))
        .route("/admin/outlets/{id}/pairing-attempts", get(routes::admin::list_pairing_attempts))
        .route("/admin/outlets/{id}/audit-logs", get(routes::admin::list_outlet_audit_logs))
        .route("/admin/license-transactions/{id}/void", post(routes::admin_licenses::void_license_transaction))
        .route("/admin/plans/{id}", patch(routes::admin::update_plan))
        .route("/admin/audit-logs", get(routes::admin::list_audit_logs))
        .route("/admin/sync/dead-letters", get(routes::admin::list_sync_dead_letters))
        .route("/admin/sync/dead-letters/{id}", delete(routes::admin::dismiss_sync_dead_letter))
        .route(
            "/admin/tax-slabs",
            get(routes::config::admin_list_tax_slabs).post(routes::config::admin_create_tax_slab),
        )
        .route(
            "/admin/tax-slabs/{code}",
            patch(routes::config::admin_update_tax_slab),
        )
        .route("/admin/rules", get(routes::config::admin_list_rules))
        .route("/admin/rules/{key}", put(routes::config::admin_update_rule));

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
        println!("# Generated secrets for Rasava Cloud API — keep PRIVATE keys secret!");
        println!("JWT_SECRET={jwt_secret}");
        println!("LICENSE_SIGNING_KID=rasava-ed25519-v1");
        println!("LICENSE_SIGNING_KEY_B64={priv_b64}");
        println!("# Public key (embedded later in Electron Client PC):");
        println!("LICENSE_PUBLIC_KEY_B64={pub_b64}");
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
    bootstrap_super_admin(&state).await?;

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
