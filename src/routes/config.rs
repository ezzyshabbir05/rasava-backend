use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::IntoResponse;
use axum::Json;
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::auth::{AdminUser, AuthUser};
use crate::db::begin_admin_tx;
use crate::error::{AppError, AppResult};
use crate::services::rules::{
    today_ist, validate_tax_components, PlatformRulesSnapshot, TaxComponentShare, TaxSlabDto,
};
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct UpsertTaxSlabRequest {
    pub code: String,
    pub tax_regime: Option<String>,
    pub label: String,
    pub rate_bps: i32,
    pub cess_bps: Option<i32>,
    pub components: Vec<TaxComponentShare>,
    pub is_default: Option<bool>,
    pub effective_from: Option<NaiveDate>,
    pub effective_to: Option<NaiveDate>,
    pub sort_order: Option<i16>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct PatchTaxSlabRequest {
    pub tax_regime: Option<String>,
    pub label: Option<String>,
    pub rate_bps: Option<i32>,
    pub cess_bps: Option<i32>,
    pub components: Option<Vec<TaxComponentShare>>,
    pub is_default: Option<bool>,
    pub effective_from: Option<NaiveDate>,
    pub effective_to: Option<NaiveDate>,
    pub sort_order: Option<i16>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateRuleRequest {
    pub value: Value,
    pub description: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct RulesPayload<'a> {
    pub version: i64,
    pub tax_slabs: Vec<&'a TaxSlabDto>,
    pub rules: &'a serde_json::Map<String, Value>,
}

async fn reload_and_broadcast_rules(state: &AppState) -> AppResult<()> {
    let fresh = PlatformRulesSnapshot::load_from_db(&state.db).await?;
    {
        let mut w = state.rules.write().await;
        *w = fresh;
    }
    let mut tx = begin_admin_tx(&state.db).await?;
    let outlets: Vec<(Uuid,)> = sqlx::query_as(
        "UPDATE outlet_sync_cursors SET settings_version = settings_version + 1, updated_at = now() RETURNING outlet_id",
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    for (oid,) in outlets {
        state.notify_outlet(oid, "SETTINGS_UPDATED");
    }
    Ok(())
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

pub async fn admin_list_tax_slabs(
    State(state): State<AppState>,
    admin: AdminUser,
) -> AppResult<Json<Vec<TaxSlabDto>>> {
    if !admin.0.role.is_super_admin() {
        return Err(AppError::forbidden("SUPER_ADMIN_REQUIRED", "Super Admin access required."));
    }
    let snap = state.rules.read().await;
    Ok(Json(snap.tax_slabs.clone()))
}

pub async fn admin_create_tax_slab(
    State(state): State<AppState>,
    admin: AdminUser,
    Json(req): Json<UpsertTaxSlabRequest>,
) -> AppResult<(StatusCode, Json<Value>)> {
    if !admin.0.role.is_super_admin() {
        return Err(AppError::forbidden("SUPER_ADMIN_REQUIRED", "Super Admin access required."));
    }
    let code = req.code.trim().to_ascii_uppercase();
    if code.len() < 2 || code.len() > 32 {
        return Err(AppError::bad_request(
            "INVALID_CODE",
            "Tax slab code must be 2–32 characters.",
        ));
    }
    let label = req.label.trim();
    if label.is_empty() {
        return Err(AppError::bad_request("INVALID_LABEL", "Label is required."));
    }
    let cess = req.cess_bps.unwrap_or(0);
    if !(0..=10_000).contains(&cess) {
        return Err(AppError::bad_request(
            "INVALID_CESS",
            "Cess must be between 0 and 10000 bps.",
        ));
    }
    validate_tax_components(req.rate_bps, &req.components)
        .map_err(|m| AppError::bad_request("INVALID_TAX_COMPONENTS", m))?;
    if let (Some(from), Some(to)) = (req.effective_from, req.effective_to)
        && to < from
    {
        return Err(AppError::bad_request(
            "INVALID_DATE_RANGE",
            "effective_to cannot be earlier than effective_from.",
        ));
    }

    let mut tx = begin_admin_tx(&state.db).await?;
    if req.is_default.unwrap_or(false) {
        sqlx::query("UPDATE tax_slabs SET is_default = FALSE WHERE is_default = TRUE")
            .execute(&mut *tx)
            .await?;
    }
    let regime = req
        .tax_regime
        .as_deref()
        .map(|s| s.trim().to_ascii_uppercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "GST".to_string());
    sqlx::query(
        r#"
        INSERT INTO tax_slabs
          (code, tax_regime, label, rate_bps, cess_bps, components, is_default, effective_from, effective_to, sort_order, is_active)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        "#,
    )
    .bind(&code)
    .bind(&regime)
    .bind(label)
    .bind(req.rate_bps)
    .bind(cess)
    .bind(serde_json::to_value(&req.components).unwrap_or_else(|_| json!([])))
    .bind(req.is_default.unwrap_or(false))
    .bind(req.effective_from)
    .bind(req.effective_to)
    .bind(req.sort_order.unwrap_or(10))
    .bind(req.is_active.unwrap_or(true))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    reload_and_broadcast_rules(&state).await?;
    Ok((StatusCode::CREATED, Json(json!({ "code": code, "ok": true }))))
}

pub async fn admin_update_tax_slab(
    State(state): State<AppState>,
    admin: AdminUser,
    Path(code): Path<String>,
    Json(req): Json<PatchTaxSlabRequest>,
) -> AppResult<Json<Value>> {
    if !admin.0.role.is_super_admin() {
        return Err(AppError::forbidden("SUPER_ADMIN_REQUIRED", "Super Admin access required."));
    }
    let norm_code = code.trim().to_ascii_uppercase();
    let existing = {
        let snap = state.rules.read().await;
        snap.tax_slabs
            .iter()
            .find(|s| s.code == norm_code)
            .cloned()
            .ok_or_else(|| AppError::not_found("SLAB_NOT_FOUND", "Tax slab not found."))?
    };

    let next_rate = req.rate_bps.unwrap_or(existing.rate_bps);
    let next_components = req.components.unwrap_or(existing.components);
    validate_tax_components(next_rate, &next_components)
        .map_err(|m| AppError::bad_request("INVALID_TAX_COMPONENTS", m))?;
    let next_cess = req.cess_bps.unwrap_or(existing.cess_bps);
    if !(0..=10_000).contains(&next_cess) {
        return Err(AppError::bad_request(
            "INVALID_CESS",
            "Cess must be between 0 and 10000 bps.",
        ));
    }

    let mut tx = begin_admin_tx(&state.db).await?;
    if req.is_default == Some(true) {
        sqlx::query("UPDATE tax_slabs SET is_default = FALSE WHERE is_default = TRUE")
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query(
        r#"
        UPDATE tax_slabs SET
          tax_regime     = COALESCE($2, tax_regime),
          label          = COALESCE($3, label),
          rate_bps       = $4,
          cess_bps       = $5,
          components     = $6,
          is_default     = COALESCE($7, is_default),
          effective_from = COALESCE($8, effective_from),
          effective_to   = COALESCE($9, effective_to),
          sort_order     = COALESCE($10, sort_order),
          is_active      = COALESCE($11, is_active)
        WHERE code = $1
        "#,
    )
    .bind(&norm_code)
    .bind(req.tax_regime.as_deref().map(|s| s.trim().to_ascii_uppercase()).filter(|s| !s.is_empty()))
    .bind(req.label.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(next_rate)
    .bind(next_cess)
    .bind(serde_json::to_value(&next_components).unwrap_or_else(|_| json!([])))
    .bind(req.is_default)
    .bind(req.effective_from)
    .bind(req.effective_to)
    .bind(req.sort_order)
    .bind(req.is_active)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    reload_and_broadcast_rules(&state).await?;
    Ok(Json(json!({ "code": norm_code, "ok": true })))
}

pub async fn admin_list_rules(
    State(state): State<AppState>,
    admin: AdminUser,
) -> AppResult<Json<Value>> {
    if !admin.0.role.is_super_admin() {
        return Err(AppError::forbidden("SUPER_ADMIN_REQUIRED", "Super Admin access required."));
    }
    let snap = state.rules.read().await;
    Ok(Json(json!({
        "version": snap.version,
        "rules": snap.rules,
    })))
}

pub async fn admin_update_rule(
    State(state): State<AppState>,
    admin: AdminUser,
    Path(rule_key): Path<String>,
    Json(req): Json<UpdateRuleRequest>,
) -> AppResult<Json<Value>> {
    if !admin.0.role.is_super_admin() {
        return Err(AppError::forbidden("SUPER_ADMIN_REQUIRED", "Super Admin access required."));
    }
    let key = rule_key.trim();
    if key.len() < 2 {
        return Err(AppError::bad_request("INVALID_RULE_KEY", "Invalid rule key."));
    }
    let mut tx = begin_admin_tx(&state.db).await?;
    sqlx::query(
        r#"
        INSERT INTO platform_rules (rule_key, value, description, version)
        VALUES ($1, $2, COALESCE($3, ''), 1)
        ON CONFLICT (rule_key) DO UPDATE SET
          value       = EXCLUDED.value,
          description = CASE WHEN $3 IS NOT NULL THEN $3 ELSE platform_rules.description END,
          version     = platform_rules.version + 1
        "#,
    )
    .bind(key)
    .bind(&req.value)
    .bind(req.description.as_deref())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    reload_and_broadcast_rules(&state).await?;
    Ok(Json(json!({ "rule_key": key, "ok": true })))
}
