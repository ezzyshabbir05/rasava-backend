use chrono::{Duration, Utc};
use jsonwebtoken::{decode, encode, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::config::AppConfig;
use crate::domain::UserRole;
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccessClaims {
    pub sub: Uuid,
    pub sid: Uuid, // Session family_id — enables instant per-device revocation
    pub tid: Option<Uuid>,
    pub role: String,
    pub typ: String, // "ACCESS"
    pub iss: String,
    pub iat: i64,
    pub exp: i64,
}

pub fn sign_access_token(
    config: &AppConfig,
    user_id: Uuid,
    session_id: Uuid,
    tenant_id: Option<Uuid>,
    role: UserRole,
) -> AppResult<String> {
    let now = Utc::now();
    let exp = now + Duration::seconds(config.jwt_access_ttl_secs);
    let claims = AccessClaims {
        sub: user_id,
        sid: session_id,
        tid: tenant_id,
        role: role.as_str().to_string(),
        typ: "ACCESS".to_string(),
        iss: config.public_api_url.clone(),
        iat: now.timestamp(),
        exp: exp.timestamp(),
    };
    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(config.jwt_secret.as_bytes()),
    )
    .map_err(|e| AppError::internal(format!("jwt sign failed: {e}")))
}

pub fn verify_access_token(config: &AppConfig, token: &str) -> AppResult<AccessClaims> {
    let mut validation = Validation::default();
    validation.set_issuer(&[&config.public_api_url]);
    let decoded = decode::<AccessClaims>(
        token,
        &DecodingKey::from_secret(config.jwt_secret.as_bytes()),
        &validation,
    )
    .map_err(|_| AppError::unauthorized("INVALID_TOKEN", "Access token is invalid or expired"))?;

    if decoded.claims.typ != "ACCESS" {
        return Err(AppError::unauthorized("INVALID_TOKEN_TYPE", "Invalid token type"));
    }
    Ok(decoded.claims)
}
