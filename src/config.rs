use anyhow::{bail, Context, Result};
use ed25519_dalek::SigningKey;
use crate::domain::lease::signing_key_from_b64;
use crate::domain::DEFAULT_API_BASE_URL;
use std::env;
use std::net::SocketAddr;

#[derive(Clone)]
pub struct AppConfig {
    pub bind_addr: SocketAddr,
    pub database_url: String,
    pub public_api_url: String,
    pub public_web_url: String,
    pub cors_origins: Vec<String>,
    pub jwt_secret: String,
    pub jwt_access_ttl_secs: i64,
    pub refresh_ttl_days: i64,
    pub cookie_secure: bool,
    pub cookie_same_site: String,
    pub cookie_domain: Option<String>,
    pub license_signing_kid: String,
    pub license_signing_key: SigningKey,
    pub license_public_key_b64: String,
    pub min_pos_app_version: String,
    pub latest_pos_app_version: String,
    pub bootstrap_admin_email: Option<String>,
    pub bootstrap_admin_password: Option<String>,
    pub bootstrap_admin_name: String,
    pub owner_email_domain: String,
}

impl AppConfig {
    pub fn from_env() -> Result<Self> {
        let host = env::var("API_HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
        let port: u16 = env::var("API_PORT")
            .unwrap_or_else(|_| "8080".to_string())
            .parse()
            .context("API_PORT must be a valid u16")?;
        let bind_addr: SocketAddr = format!("{host}:{port}").parse()?;

        let database_url =
            env::var("DATABASE_URL").context("DATABASE_URL environment variable is required")?;

        let public_api_url = env::var("PUBLIC_API_URL")
            .unwrap_or_else(|_| DEFAULT_API_BASE_URL.to_string())
            .trim_end_matches('/')
            .to_string();

        let public_web_url = env::var("PUBLIC_WEB_URL")
            .unwrap_or_else(|_| "https://app.rasava.in".to_string())
            .trim_end_matches('/')
            .to_string();

        let cors_raw = env::var("CORS_ORIGINS")
            .unwrap_or_else(|_| "https://app.rasava.in".to_string());
        let cors_origins: Vec<String> = cors_raw
            .split(',')
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty())
            .collect();

        let jwt_secret = env::var("JWT_SECRET").context("JWT_SECRET is required")?;
        if jwt_secret.len() < 32 {
            bail!("JWT_SECRET must be at least 32 characters long");
        }

        let jwt_access_ttl_secs: i64 = env::var("JWT_ACCESS_TTL_SECS")
            .unwrap_or_else(|_| "900".to_string())
            .parse()
            .context("JWT_ACCESS_TTL_SECS must be an integer")?;
        let refresh_ttl_days: i64 = env::var("REFRESH_TTL_DAYS")
            .unwrap_or_else(|_| "30".to_string())
            .parse()
            .context("REFRESH_TTL_DAYS must be an integer")?;

        let cookie_secure = env::var("COOKIE_SECURE")
            .map(|v| matches!(v.as_str(), "true" | "1" | "yes"))
            .unwrap_or(true);
        // Default to "lax" for same-site production (app.rasava.in <-> api.rasava.in).
        // Set COOKIE_SAME_SITE=none explicitly in .env for localhost web dev targeting remote API.
        let cookie_same_site = env::var("COOKIE_SAME_SITE")
            .unwrap_or_else(|_| "lax".to_string())
            .trim()
            .to_ascii_lowercase();
        let cookie_domain = env::var("COOKIE_DOMAIN")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let license_signing_kid =
            env::var("LICENSE_SIGNING_KID").unwrap_or_else(|_| "rasava-ed25519-v1".to_string());
        let priv_b64 = env::var("LICENSE_SIGNING_KEY_B64")
            .context("LICENSE_SIGNING_KEY_B64 is required (run `rasava-api keygen`)")?;
        let license_signing_key = signing_key_from_b64(&priv_b64)
            .map_err(|e| anyhow::anyhow!("Invalid LICENSE_SIGNING_KEY_B64: {e}"))?;

        use base64::engine::general_purpose::URL_SAFE_NO_PAD;
        use base64::Engine;
        let license_public_key_b64 =
            URL_SAFE_NO_PAD.encode(license_signing_key.verifying_key().to_bytes());

        let min_pos_app_version =
            env::var("MIN_POS_APP_VERSION").unwrap_or_else(|_| "0.1.0".to_string()).trim().to_string();
        let latest_pos_app_version =
            env::var("LATEST_POS_APP_VERSION").unwrap_or_else(|_| "0.1.0".to_string()).trim().to_string();

        let bootstrap_admin_email = env::var("BOOTSTRAP_ADMIN_EMAIL")
            .ok()
            .map(|s| s.trim().to_lowercase())
            .filter(|s| !s.is_empty());
        let bootstrap_admin_password = env::var("BOOTSTRAP_ADMIN_PASSWORD")
            .ok()
            .filter(|s| !s.is_empty());
        let bootstrap_admin_name = env::var("BOOTSTRAP_ADMIN_NAME")
            .unwrap_or_else(|_| "Rasava Super Admin".to_string());
        let owner_email_domain = env::var("OWNER_EMAIL_DOMAIN")
            .unwrap_or_else(|_| "rasava.in".to_string())
            .trim()
            .to_lowercase();

        Ok(Self {
            bind_addr,
            database_url,
            public_api_url,
            public_web_url,
            cors_origins,
            jwt_secret,
            jwt_access_ttl_secs,
            refresh_ttl_days,
            cookie_secure,
            cookie_same_site,
            cookie_domain,
            license_signing_kid,
            license_signing_key,
            license_public_key_b64,
            min_pos_app_version,
            latest_pos_app_version,
            bootstrap_admin_email,
            bootstrap_admin_password,
            bootstrap_admin_name,
            owner_email_domain,
        })
    }
}
