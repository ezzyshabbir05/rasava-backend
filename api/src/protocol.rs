use axum::http::HeaderMap;
use serde_json::json;

use crate::error::{AppError, AppResult};

/// Monotonic major wire protocol version for Rasava Cloud <-> Main Terminal <-> Web communication.
/// Bump ONLY on breaking wire changes; additive optional JSON fields keep the same version.
pub const PROTOCOL_VERSION: u32 = 1;
pub const MIN_SUPPORTED_PROTOCOL_VERSION: u32 = 1;

pub const PROTOCOL_HEADER: &str = "x-rasava-protocol";
pub const MIN_PROTOCOL_HEADER: &str = "x-rasava-min-protocol";
pub const APP_VERSION_HEADER: &str = "x-rasava-app-version";
pub const CLIENT_KIND_HEADER: &str = "x-rasava-client-kind";
pub const API_VERSION_HEADER: &str = "x-rasava-api-version";
pub const REQUEST_ID_HEADER: &str = "x-request-id";

/// Explicit feature flags advertised by Cloud so older/newer terminals negotiate safely.
pub const SERVER_CAPABILITIES: &[&str] = &[
    "delta_sync_v1",
    "outbox_idempotent_v1",
    "sync_deferred_v1",
    "sse_push_v1",
    "token_rotation_grace_v1",
    "menu_2tier_v1",
];

pub fn capabilities_vec() -> Vec<&'static str> {
    SERVER_CAPABILITIES.to_vec()
}

/// Negotiated client compatibility metadata parsed from request headers.
#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct ClientCompatInfo {
    pub client_proto: u32,
    pub negotiated_proto: u32,
    pub client_app_version: Option<String>,
    pub client_kind: Option<String>,
    pub server_is_older: bool,
}

/// Parses optional `X-Rasava-Protocol`, `X-Rasava-App-Version`, and `X-Rasava-Client-Kind` headers.
/// Rejects clients strictly older than `MIN_SUPPORTED_PROTOCOL_VERSION` with structured HTTP `426`.
pub fn check_protocol_compat(headers: &HeaderMap) -> AppResult<ClientCompatInfo> {
    let parsed: u32 = match headers.get(PROTOCOL_HEADER).and_then(|v| v.to_str().ok()) {
        None => 1, // Legacy clients without protocol header default to v1 while v1 is supported.
        Some(raw) => raw.trim().parse().map_err(|_| {
            AppError::bad_request("INVALID_PROTOCOL_HEADER", "Invalid protocol version header.")
        })?,
    };
    if parsed < MIN_SUPPORTED_PROTOCOL_VERSION {
        return Err(AppError::upgrade_required(
            "This terminal version is no longer supported. Please update the application.",
            json!({
                "target": headers
                    .get(CLIENT_KIND_HEADER)
                    .and_then(|v| v.to_str().ok())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("master"),
                "client_protocol_version": parsed,
                "protocol_version": PROTOCOL_VERSION,
                "min_protocol_version": MIN_SUPPORTED_PROTOCOL_VERSION,
            }),
        ));
    }
    let client_app_version = headers
        .get(APP_VERSION_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(64).collect::<String>());
    let client_kind = headers
        .get(CLIENT_KIND_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(32).collect::<String>());
    let server_is_older = parsed > PROTOCOL_VERSION;
    if server_is_older {
        tracing::debug!(
            client_proto = parsed,
            server_proto = PROTOCOL_VERSION,
            client_app_version = ?client_app_version,
            "Client protocol is newer than server; negotiating down to server version"
        );
    }
    Ok(ClientCompatInfo {
        client_proto: parsed,
        negotiated_proto: parsed.min(PROTOCOL_VERSION),
        client_app_version,
        client_kind,
        server_is_older,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::{HeaderValue, StatusCode};

    #[test]
    fn allows_missing_or_supported_protocol_header() {
        let empty = HeaderMap::new();
        let info = check_protocol_compat(&empty).unwrap();
        assert_eq!(info.client_proto, 1);
        assert_eq!(info.negotiated_proto, 1);
        assert!(!info.server_is_older);

        let mut ok = HeaderMap::new();
        ok.insert(PROTOCOL_HEADER, HeaderValue::from_static("1"));
        ok.insert(APP_VERSION_HEADER, HeaderValue::from_static("0.1.0"));
        let info = check_protocol_compat(&ok).unwrap();
        assert_eq!(info.client_app_version.as_deref(), Some("0.1.0"));
    }

    #[test]
    fn negotiates_down_when_client_protocol_is_newer() {
        let mut newer = HeaderMap::new();
        newer.insert(PROTOCOL_HEADER, HeaderValue::from_static("2"));
        let info = check_protocol_compat(&newer).unwrap();
        assert_eq!(info.client_proto, 2);
        assert_eq!(info.negotiated_proto, PROTOCOL_VERSION);
        assert!(info.server_is_older);
    }

    #[test]
    fn rejects_protocol_below_minimum_with_structured_426() {
        let mut old = HeaderMap::new();
        old.insert(PROTOCOL_HEADER, HeaderValue::from_static("0"));
        let err = check_protocol_compat(&old).unwrap_err();
        assert_eq!(err.status, StatusCode::UPGRADE_REQUIRED);
        assert_eq!(err.code, "PROTOCOL_UPGRADE_REQUIRED");
        assert!(err.details.is_some());
    }
}
