use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::auth::TenantUser;
use crate::db::begin_tenant_tx;
use crate::domain::new_id;
use crate::error::{AppError, AppResult};
use crate::services::outlet_defaults::ensure_outlet_defaults;
use crate::state::AppState;

#[derive(Debug, Serialize, FromRow)]
pub struct FloorSectionDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub name: String,
    pub service_charge_enabled: bool,
    pub service_charge_bps: i32,
    pub display_order: i16,
    pub is_active: bool,
    pub version: i64,
}

#[derive(Debug, Serialize, FromRow)]
pub struct DiningTableDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub section_id: Uuid,
    pub table_code: String,
    pub seat_capacity: i16,
    pub display_order: i16,
    pub is_active: bool,
    pub version: i64,
}

#[derive(Debug, Serialize)]
pub struct TablesBundle {
    pub sections: Vec<FloorSectionDto>,
    pub tables: Vec<DiningTableDto>,
}

#[derive(Debug, Deserialize)]
pub struct UpsertSectionRequest {
    pub name: String,
    pub service_charge_enabled: Option<bool>,
    pub service_charge_bps: Option<i32>,
    pub display_order: Option<i16>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct UpsertTableRequest {
    pub section_id: Uuid,
    pub table_code: String,
    pub capacity: Option<i16>,
    pub display_order: Option<i16>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct BulkCreateTablesRequest {
    pub section_id: Uuid,
    pub prefix: String,
    pub start_num: i16,
    pub end_num: i16,
    pub capacity: Option<i16>,
}

async fn bump_tables_cursor(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
) -> AppResult<i64> {
    ensure_outlet_defaults(tx, tenant_id, outlet_id).await?;
    let ver: i64 = sqlx::query_scalar(
        "UPDATE outlet_sync_cursors SET tables_version = tables_version + 1 WHERE outlet_id = $1 RETURNING tables_version",
    )
    .bind(outlet_id)
    .fetch_one(&mut **tx)
    .await?;
    Ok(ver)
}

pub async fn load_tables_bundle(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
) -> AppResult<TablesBundle> {
    let sections = sqlx::query_as::<_, FloorSectionDto>(
        r#"
        SELECT id, outlet_id, name, service_charge_enabled, service_charge_bps, display_order, is_active, version
        FROM floor_sections
        WHERE outlet_id = $1
        ORDER BY display_order ASC, name ASC
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let tables = sqlx::query_as::<_, DiningTableDto>(
        r#"
        SELECT id, outlet_id, section_id, table_code, seat_capacity, display_order, is_active, version
        FROM dining_tables
        WHERE outlet_id = $1
        ORDER BY display_order ASC, table_code ASC
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    Ok(TablesBundle { sections, tables })
}

pub async fn get_floorplan(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<TablesBundle>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let bundle = load_tables_bundle(&mut tx, outlet_id).await?;
    tx.commit().await?;
    Ok(Json(bundle))
}

pub async fn create_section(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<UpsertSectionRequest>,
) -> AppResult<(StatusCode, Json<FloorSectionDto>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can edit floor areas"));
    }
    let name = req.name.trim();
    if name.len() < 2 || name.len() > 60 {
        return Err(AppError::bad_request("INVALID_NAME", "Area name must be 2–60 characters."));
    }
    let bps = req.service_charge_bps.unwrap_or(0).clamp(0, 2500);
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let dto = sqlx::query_as::<_, FloorSectionDto>(
        r#"
        INSERT INTO floor_sections
          (id, tenant_id, outlet_id, name, service_charge_enabled, service_charge_bps, display_order, is_active, version)
        VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, 1)
        RETURNING id, outlet_id, name, service_charge_enabled, service_charge_bps, display_order, is_active, version
        "#,
    )
    .bind(new_id())
    .bind(user.tenant_id)
    .bind(outlet_id)
    .bind(name)
    .bind(req.service_charge_enabled.unwrap_or(false))
    .bind(bps)
    .bind(req.display_order.unwrap_or(1).max(0))
    .bind(req.is_active.unwrap_or(true))
    .fetch_one(&mut *tx)
    .await?;
    bump_tables_cursor(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "TABLES_UPDATED");
    Ok((StatusCode::CREATED, Json(dto)))
}

pub async fn update_section(
    State(state): State<AppState>,
    user: TenantUser,
    Path(section_id): Path<Uuid>,
    Json(req): Json<UpsertSectionRequest>,
) -> AppResult<Json<FloorSectionDto>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let name = req.name.trim();
    if name.len() < 2 || name.len() > 60 {
        return Err(AppError::bad_request("INVALID_NAME", "Area name must be 2–60 characters."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let dto = sqlx::query_as::<_, FloorSectionDto>(
        r#"
        UPDATE floor_sections SET
          name                   = $2,
          service_charge_enabled = COALESCE($3, service_charge_enabled),
          service_charge_bps     = COALESCE($4, service_charge_bps),
          display_order          = COALESCE($5, display_order),
          is_active              = COALESCE($6, is_active),
          version                = version + 1
        WHERE id = $1
        RETURNING id, outlet_id, name, service_charge_enabled, service_charge_bps, display_order, is_active, version
        "#,
    )
    .bind(section_id)
    .bind(name)
    .bind(req.service_charge_enabled)
    .bind(req.service_charge_bps.map(|v| v.clamp(0, 2500)))
    .bind(req.display_order)
    .bind(req.is_active)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("SECTION_NOT_FOUND", "Floor area not found"))?;
    bump_tables_cursor(&mut tx, user.tenant_id, dto.outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(dto.outlet_id, "TABLES_UPDATED");
    Ok(Json(dto))
}

pub async fn delete_section(
    State(state): State<AppState>,
    user: TenantUser,
    Path(section_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let outlet_id: Option<Uuid> = sqlx::query_scalar("DELETE FROM floor_sections WHERE id = $1 RETURNING outlet_id")
        .bind(section_id)
        .fetch_optional(&mut *tx)
        .await?;
    let Some(outlet_id) = outlet_id else {
        return Err(AppError::not_found("SECTION_NOT_FOUND", "Floor area not found"));
    };
    bump_tables_cursor(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "TABLES_UPDATED");
    Ok(StatusCode::NO_CONTENT)
}

async fn ensure_section_belongs_to_outlet(
    tx: &mut Transaction<'_, Postgres>,
    section_id: Uuid,
    outlet_id: Uuid,
) -> AppResult<()> {
    let valid: Option<(Uuid,)> = sqlx::query_as(
        "SELECT id FROM floor_sections WHERE id = $1 AND outlet_id = $2",
    )
    .bind(section_id)
    .bind(outlet_id)
    .fetch_optional(&mut **tx)
    .await?;
    if valid.is_none() {
        return Err(AppError::bad_request(
            "INVALID_SECTION",
            "Floor area does not belong to this outlet.",
        ));
    }
    Ok(())
}

pub async fn create_table(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<UpsertTableRequest>,
) -> AppResult<(StatusCode, Json<DiningTableDto>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let code = req.table_code.trim().to_ascii_uppercase();
    if code.is_empty() || code.len() > 16 {
        return Err(AppError::bad_request("INVALID_TABLE_CODE", "Table code must be 1–16 characters."));
    }
    let cap = req.capacity.unwrap_or(4).clamp(1, 50);
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    ensure_section_belongs_to_outlet(&mut tx, req.section_id, outlet_id).await?;
    let dto = sqlx::query_as::<_, DiningTableDto>(
        r#"
        INSERT INTO dining_tables
          (id, tenant_id, outlet_id, section_id, table_code, seat_capacity, display_order, is_active, version)
        VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, 1)
        RETURNING id, outlet_id, section_id, table_code, seat_capacity, display_order, is_active, version
        "#,
    )
    .bind(new_id())
    .bind(user.tenant_id)
    .bind(outlet_id)
    .bind(req.section_id)
    .bind(&code)
    .bind(cap)
    .bind(req.display_order.unwrap_or(1).max(0))
    .bind(req.is_active.unwrap_or(true))
    .fetch_one(&mut *tx)
    .await?;
    bump_tables_cursor(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "TABLES_UPDATED");
    Ok((StatusCode::CREATED, Json(dto)))
}

pub async fn bulk_create_tables(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<BulkCreateTablesRequest>,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let prefix = req.prefix.trim().to_ascii_uppercase();
    if prefix.len() > 8 || req.start_num < 1 || req.end_num < req.start_num || (req.end_num - req.start_num) > 50 {
        return Err(AppError::bad_request(
            "INVALID_BULK_RANGE",
            "Specify a valid range (max 50 tables per batch, e.g. T1–T12).",
        ));
    }
    let cap = req.capacity.unwrap_or(4).clamp(1, 50);
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    ensure_section_belongs_to_outlet(&mut tx, req.section_id, outlet_id).await?;
    let mut created = 0usize;
    for num in req.start_num..=req.end_num {
        let code = format!("{prefix}{num}");
        let res = sqlx::query(
            r#"
            INSERT INTO dining_tables (id, tenant_id, outlet_id, section_id, table_code, seat_capacity, display_order, is_active, version)
            VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, 1)
            ON CONFLICT (outlet_id, table_code) DO NOTHING
            "#,
        )
        .bind(new_id())
        .bind(user.tenant_id)
        .bind(outlet_id)
        .bind(req.section_id)
        .bind(&code)
        .bind(cap)
        .bind(num)
        .execute(&mut *tx)
        .await?;
        created += res.rows_affected() as usize;
    }
    bump_tables_cursor(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "TABLES_UPDATED");
    Ok((StatusCode::CREATED, Json(serde_json::json!({ "created": created }))))
}

pub async fn update_table(
    State(state): State<AppState>,
    user: TenantUser,
    Path(table_id): Path<Uuid>,
    Json(req): Json<UpsertTableRequest>,
) -> AppResult<Json<DiningTableDto>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let code = req.table_code.trim().to_ascii_uppercase();
    if code.is_empty() || code.len() > 16 {
        return Err(AppError::bad_request("INVALID_TABLE_CODE", "Table code must be 1–16 characters."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let target_outlet: Option<Uuid> = sqlx::query_scalar("SELECT outlet_id FROM dining_tables WHERE id = $1")
        .bind(table_id)
        .fetch_optional(&mut *tx)
        .await?;
    let Some(target_outlet_id) = target_outlet else {
        return Err(AppError::not_found("TABLE_NOT_FOUND", "Table not found"));
    };
    ensure_section_belongs_to_outlet(&mut tx, req.section_id, target_outlet_id).await?;
    let dto = sqlx::query_as::<_, DiningTableDto>(
        r#"
        UPDATE dining_tables SET
          section_id    = $2,
          table_code    = $3,
          seat_capacity = COALESCE($4, seat_capacity),
          display_order = COALESCE($5, display_order),
          is_active     = COALESCE($6, is_active),
          version       = version + 1
        WHERE id = $1
        RETURNING id, outlet_id, section_id, table_code, seat_capacity, display_order, is_active, version
        "#,
    )
    .bind(table_id)
    .bind(req.section_id)
    .bind(&code)
    .bind(req.capacity.map(|c| c.clamp(1, 50)))
    .bind(req.display_order)
    .bind(req.is_active)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("TABLE_NOT_FOUND", "Table not found"))?;
    bump_tables_cursor(&mut tx, user.tenant_id, dto.outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(dto.outlet_id, "TABLES_UPDATED");
    Ok(Json(dto))
}

pub async fn delete_table(
    State(state): State<AppState>,
    user: TenantUser,
    Path(table_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions"));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let outlet_id: Option<Uuid> = sqlx::query_scalar("DELETE FROM dining_tables WHERE id = $1 RETURNING outlet_id")
        .bind(table_id)
        .fetch_optional(&mut *tx)
        .await?;
    let Some(outlet_id) = outlet_id else {
        return Err(AppError::not_found("TABLE_NOT_FOUND", "Table not found"));
    };
    bump_tables_cursor(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "TABLES_UPDATED");
    Ok(StatusCode::NO_CONTENT)
}
