pub mod extractors;
pub mod jwt;
pub mod password;
pub mod sessions;

use axum::http::HeaderMap;
use axum_extra::extract::cookie::{Cookie, SameSite};

use crate::config::AppConfig;
use crate::domain::{DeviceRole, UserRole};

pub use extractors::{AdminUser, AuthUser, DeviceAuth, TenantUser};
pub use jwt::sign_access_token;
pub use password::{
    generate_device_token, generate_opaque_token, hash_json_payload, hash_password, hash_token,
    verify_password,
};

pub const REFRESH_COOKIE: &str = "rasava_rt";

pub fn parse_user_role(s: &str) -> UserRole {
    match s {
        "SUPER_ADMIN" => UserRole::SuperAdmin,
        "SUPPORT_ADMIN" => UserRole::SupportAdmin,
        "TENANT_OWNER" => UserRole::TenantOwner,
        "TENANT_MANAGER" => UserRole::TenantManager,
        "OUTLET_MANAGER" => UserRole::OutletManager,
        _ => UserRole::Cashier,
    }
}

pub fn parse_device_role(s: &str) -> DeviceRole {
    match s {
        "SECONDARY_PC" => DeviceRole::SecondaryPc,
        "CAPTAIN" => DeviceRole::Captain,
        "KDS" => DeviceRole::Kds,
        _ => DeviceRole::MasterPc,
    }
}

pub fn build_refresh_cookie(
    config: &AppConfig,
    raw_token: String,
    clear: bool,
) -> Cookie<'static> {
    let mut b = Cookie::build((REFRESH_COOKIE, if clear { String::new() } else { raw_token }))
        .path("/api/v1/auth")
        .http_only(true)
        .secure(config.cookie_secure)
        .same_site(SameSite::Lax);

    if let Some(ref domain) = config.cookie_domain {
        b = b.domain(domain.clone());
    }
    if clear {
        b = b.max_age(time::Duration::seconds(0));
    } else {
        b = b.max_age(time::Duration::days(config.refresh_ttl_days));
    }
    b.build()
}

pub fn extract_bearer(headers: &HeaderMap) -> Option<&str> {
    let raw = headers.get(axum::http::header::AUTHORIZATION)?.to_str().ok()?;
    raw.strip_prefix("Bearer ").map(str::trim)
}

pub fn extract_client_ip(headers: &HeaderMap) -> Option<String> {
    // Prefer proxy-overwritten X-Real-IP (set by Caddy `header_up X-Real-IP {remote_host}`)
    // so clients cannot spoof X-Forwarded-For to bypass pairing/auth rate limits.
    if let Some(real) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
        let ip = real.trim();
        if !ip.is_empty() {
            return Some(ip.to_string());
        }
    }
    if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        return xff.split(',').next_back().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    }
    None
}

pub fn extract_user_agent(headers: &HeaderMap) -> Option<String> {
    headers
        .get(axum::http::header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(256).collect())
}

pub fn extract_idempotency_key(headers: &HeaderMap) -> Option<String> {
    headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .map(str::to_string)
}
