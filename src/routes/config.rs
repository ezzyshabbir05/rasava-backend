use axum::extract::State;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::IntoResponse;
use axum::Json;
use serde::Serialize;
use serde_json::Value;

use crate::auth::AuthUser;
use crate::error::AppResult;
use crate::services::rules::{today_ist, TaxSlabDto};
use crate::state::AppState;

#[derive(Debug, Serialize)]
pub struct RulesPayload<'a> {
    pub version: i64,
    pub tax_slabs: Vec<&'a TaxSlabDto>,
    pub rules: &'a serde_json::Map<String, Value>,
}

/// Public/authenticated read endpoint returning active tax slabs & platform rules with ETag support.
pub async fn get_public_rules(
    State(state): State<AppState>,
    _user: AuthUser,
    headers: HeaderMap,
) -> AppResult<axum::response::Response> {
    let snap = state.rules.read().await;
    let etag = format!("\"{}\"", snap.version);
    if headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.trim() == etag)
    {
        return Ok(StatusCode::NOT_MODIFIED.into_response());
    }

    let today = today_ist();
    let payload = RulesPayload {
        version: snap.version,
        tax_slabs: snap.active_tax_slabs_on(today),
        rules: &snap.rules,
    };
    let mut resp = Json(payload).into_response();
    if let Ok(hv) = HeaderValue::from_str(&etag) {
        resp.headers_mut().insert(header::ETAG, hv);
    }
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=60"),
    );
    Ok(resp)
}
