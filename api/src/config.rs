use anyhow::{Context, Result};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ed25519_dalek::SigningKey;
use std::env;
use std::net::SocketAddr;

use crate::domain::lease::signing_key_from_b64;
use crate::domain::DEFAULT_API_BASE_URL;

#[derive(Clone)]
pub struct AppConfig {
    pub bind_addr: SocketAddr,
    pub database_url: String,
    pub public_api_url: String,
    pub public_web_url: String,
    pub license_signing_kid: String,
    pub license_signing_key: SigningKey,
    pub license_public_key_b64: String,
    pub license_prev_signing_kid: Option<String>,
    pub license_prev_public_key_b64: Option<String>,
    pub min_pos_app_version: String,
    pub latest_pos_app_version: String,
    pub pos_download_url: String,
    pub allow_migrate_on_boot: bool,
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

        let license_signing_kid =
            env::var("LICENSE_SIGNING_KID").unwrap_or_else(|_| "rasava-ed25519-v1".to_string());
        let priv_b64 = env::var("LICENSE_SIGNING_KEY_B64")
            .context("LICENSE_SIGNING_KEY_B64 is required (run `rasava-api keygen`)")?;
        let license_signing_key = signing_key_from_b64(&priv_b64)
            .map_err(|e| anyhow::anyhow!("Invalid LICENSE_SIGNING_KEY_B64: {e}"))?;

        let license_public_key_b64 =
            URL_SAFE_NO_PAD.encode(license_signing_key.verifying_key().to_bytes());

        let license_prev_signing_kid = env::var("LICENSE_PREV_SIGNING_KID")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let license_prev_public_key_b64 = env::var("LICENSE_PREV_SIGNING_PUBKEY_B64")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let min_pos_app_version = env::var("MIN_POS_APP_VERSION")
            .unwrap_or_else(|_| "0.1.0".to_string())
            .trim()
            .to_string();
        let latest_pos_app_version = env::var("LATEST_POS_APP_VERSION")
            .unwrap_or_else(|_| "0.1.0".to_string())
            .trim()
            .to_string();
        let pos_download_url = env::var("POS_DOWNLOAD_URL")
            .unwrap_or_else(|_| "https://downloads.rasava.in/pos/".to_string())
            .trim()
            .to_string();
        let allow_migrate_on_boot = env::var("ALLOW_MIGRATE_ON_BOOT")
            .map(|v| matches!(v.to_ascii_lowercase().as_str(), "true" | "1" | "yes"))
            .unwrap_or(false);

        Ok(Self {
            bind_addr,
            database_url,
            public_api_url,
            public_web_url,
            license_signing_kid,
            license_signing_key,
            license_public_key_b64,
            license_prev_signing_kid,
            license_prev_public_key_b64,
            min_pos_app_version,
            latest_pos_app_version,
            pos_download_url,
            allow_migrate_on_boot,
        })
    }
}
