use axum::http::{HeaderMap, StatusCode};

use crate::error::{AppError, AppResult};

/// Monotonic major wire protocol version for Rasava Cloud <-> Main Terminal communication.
/// Bump ONLY on breaking wire changes; additive optional JSON fields keep the same version.
pub const PROTOCOL_VERSION: u32 = 1;
pub const MIN_SUPPORTED_PROTOCOL_VERSION: u32 = 1;

pub const PROTOCOL_HEADER: &str = "x-rasava-protocol";
pub const APP_VERSION_HEADER: &str = "x-rasava-app-version";
pub const REQUEST_ID_HEADER: &str = "x-request-id";

/// Explicit feature flags advertised by Cloud so older/newer terminals negotiate safely.
pub const SERVER_CAPABILITIES: &[&str] = &[
    "delta_sync_v1",
    "outbox_idempotent_v1",
    "sse_push_v1",
    "token_rotation_grace_v1",
    "menu_2tier_v1",
];

pub fn capabilities_vec() -> Vec<&'static str> {
    SERVER_CAPABILITIES.to_vec()
}

/// Parses the optional `X-Rasava-Protocol` header and rejects clients strictly older than
/// `MIN_SUPPORTED_PROTOCOL_VERSION` with HTTP `426 Upgrade Required`.
pub fn check_protocol_compat(headers: &HeaderMap) -> AppResult<u32> {
    let Some(raw) = headers.get(PROTOCOL_HEADER).and_then(|v| v.to_str().ok()) else {
        // Clients before protocol headers were introduced are treated as v1 while v1 is supported.
        return Ok(1);
    };
    let parsed: u32 = raw.trim().parse().map_err(|_| {
        AppError::bad_request("INVALID_PROTOCOL_HEADER", "Invalid protocol version header.")
    })?;
    if parsed < MIN_SUPPORTED_PROTOCOL_VERSION {
        return Err(AppError {
            status: StatusCode::UPGRADE_REQUIRED,
            code: "PROTOCOL_UPGRADE_REQUIRED",
            message: "This terminal version is no longer supported. Please update the application.".to_string(),
        });
    }
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn allows_missing_or_supported_protocol_header() {
        let empty = HeaderMap::new();
        assert_eq!(check_protocol_compat(&empty).unwrap(), 1);

        let mut ok = HeaderMap::new();
        ok.insert(PROTOCOL_HEADER, HeaderValue::from_static("1"));
        assert_eq!(check_protocol_compat(&ok).unwrap(), 1);
    }

    #[test]
    fn rejects_protocol_below_minimum_with_426() {
        let mut old = HeaderMap::new();
        old.insert(PROTOCOL_HEADER, HeaderValue::from_static("0"));
        let err = check_protocol_compat(&old).unwrap_err();
        assert_eq!(err.status, StatusCode::UPGRADE_REQUIRED);
        assert_eq!(err.code, "PROTOCOL_UPGRADE_REQUIRED");
    }
}
