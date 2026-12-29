use std::collections::{BTreeMap, HashSet};

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use serde::{Deserialize, Deserializer, Serialize};
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::auth::TenantUser;
use crate::db::begin_tenant_tx;
use crate::domain::new_id;
use crate::error::{AppError, AppResult};
use crate::services::outlet_defaults::ensure_outlet_defaults;
use crate::state::AppState;

/// Distinguishes omitted JSON field (`None`) from explicit `null` (`Some(None)`).
fn deserialize_some<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

// =====================================================================
// DTOs (POS-sync compatible)
// =====================================================================

#[derive(Debug, Clone, Serialize, FromRow)]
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

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct DiningTableDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub section_id: Option<Uuid>,
    pub table_code: String,
    pub seat_capacity: Option<i16>,
    pub display_order: i16,
    pub is_active: bool,
    pub version: i64,
}

/// Lean bundle used by Master Station / POS SQLite sync (`tables_bundle`).
/// Kept intentionally minimal so POS desktop contract stays stable.
#[derive(Debug, Serialize)]
pub struct TablesBundle {
    pub sections: Vec<FloorSectionDto>,
    pub tables: Vec<DiningTableDto>,
}

#[derive(Debug, Default, Serialize)]
pub struct FloorSectionStatsDto {
    pub table_count: i64,
    pub active_table_count: i64,
    pub total_seats: i64,
    pub active_seats: i64,
    pub price_override_count: i64,
    pub active_order_count: i64,
}

#[derive(Debug, Default, Serialize)]
pub struct FloorplanSummaryDto {
    pub total_sections: i64,
    pub active_sections: i64,
    pub total_tables: i64,
    pub active_tables: i64,
    pub total_seats: i64,
    pub active_seats: i64,
    pub service_charge_sections: i64,
    pub tables_with_active_orders: i64,
}

/// Enriched response returned by `GET /api/v1/outlets/{id}/floorplan`.
/// Keeps `sections` and `tables` top-level for full backward compatibility.
#[derive(Debug, Serialize)]
pub struct FloorplanResponse {
    pub sections: Vec<FloorSectionDto>,
    pub tables: Vec<DiningTableDto>,
    pub summary: FloorplanSummaryDto,
    pub section_stats: BTreeMap<Uuid, FloorSectionStatsDto>,
    pub table_active_orders: BTreeMap<Uuid, i64>,
}

// =====================================================================
// Request Payloads
// =====================================================================

#[derive(Debug, Deserialize)]
pub struct CreateSectionRequest {
    pub name: String,
    pub service_charge_enabled: Option<bool>,
    pub service_charge_bps: Option<i32>,
    pub display_order: Option<i16>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateSectionRequest {
    pub name: Option<String>,
    pub service_charge_enabled: Option<bool>,
    pub service_charge_bps: Option<i32>,
    pub display_order: Option<i16>,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct SetSectionTablesActiveRequest {
    pub is_active: bool,
}

#[derive(Debug, Deserialize)]
pub struct ReorderSectionsRequest {
    pub ordered_ids: Vec<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct CreateTableRequest {
    pub section_id: Option<Uuid>,
    pub table_code: String,
    #[serde(alias = "capacity")]
    pub seat_capacity: Option<i16>,
    pub display_order: Option<i16>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateTableRequest {
    #[serde(default, deserialize_with = "deserialize_some")]
    pub section_id: Option<Option<Uuid>>,
    pub table_code: Option<String>,
    #[serde(default, alias = "capacity", deserialize_with = "deserialize_some")]
    pub seat_capacity: Option<Option<i16>>,
    pub display_order: Option<i16>,
    pub is_active: Option<bool>,
    pub expected_version: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct BulkCreateTablesRequest {
    pub section_id: Option<Uuid>,
    pub prefix: String,
    pub start_num: i16,
    pub end_num: i16,
    #[serde(alias = "capacity")]
    pub seat_capacity: Option<i16>,
    #[serde(default)]
    pub zero_pad: bool,
}

#[derive(Debug, Serialize)]
pub struct BulkCreateTablesResponse {
    pub created: usize,
    pub skipped: usize,
    pub skipped_codes: Vec<String>,
    pub tables: Vec<DiningTableDto>,
}

#[derive(Debug, Deserialize)]
pub struct ReorderTablesRequest {
    pub section_id: Option<Uuid>,
    pub ordered_ids: Vec<Uuid>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BulkTableActionRequest {
    Move {
        table_ids: Vec<Uuid>,
        target_section_id: Option<Uuid>,
    },
    SetCapacity {
        table_ids: Vec<Uuid>,
        #[serde(alias = "capacity")]
        seat_capacity: Option<i16>,
    },
    SetActive {
        table_ids: Vec<Uuid>,
        is_active: bool,
    },
    Delete {
        table_ids: Vec<Uuid>,
    },
}

// =====================================================================
// Pure Domain Validators (Unit-Tested)
// =====================================================================

fn normalize_section_name(raw: &str) -> AppResult<String> {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let len = collapsed.chars().count();
    if !(2..=60).contains(&len) {
        return Err(AppError::bad_request(
            "INVALID_NAME",
            "Area name must be 2–60 characters.",
        ));
    }
    Ok(collapsed)
}

fn normalize_table_code(raw: &str) -> AppResult<String> {
    let code = raw.trim().to_ascii_uppercase();
    let len = code.len();
    if len == 0 || len > 16 {
        return Err(AppError::bad_request(
            "INVALID_TABLE_CODE",
            "Table code must be 1–16 characters.",
        ));
    }
    if !code
        .bytes()
        .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
    {
        return Err(AppError::bad_request(
            "INVALID_TABLE_CODE",
            "Table code may only contain letters, numbers, hyphens, and underscores.",
        ));
    }
    Ok(code)
}

fn normalize_seat_capacity(raw: i16, max_cap: i16) -> AppResult<i16> {
    if !(1..=max_cap).contains(&raw) {
        return Err(AppError::bad_request(
            "INVALID_SEAT_CAPACITY",
            format!("Seat capacity must be between 1 and {max_cap}."),
        ));
    }
    Ok(raw)
}

fn normalize_service_charge(enabled: bool, bps: i32, max_bps: i32) -> AppResult<(bool, i32)> {
    if !enabled {
        return Ok((false, 0));
    }
    if !(0..=max_bps).contains(&bps) {
        return Err(AppError::bad_request(
            "INVALID_SERVICE_CHARGE",
            format!("Service charge must be between 0% and {}%.", max_bps / 100),
        ));
    }
    Ok((true, bps))
}

fn generate_bulk_codes(prefix_raw: &str, start_num: i16, end_num: i16, zero_pad: bool, max_batch: i16) -> AppResult<Vec<String>> {
    let prefix = prefix_raw.trim().to_ascii_uppercase();
    if prefix.len() > 8 {
        return Err(AppError::bad_request(
            "INVALID_PREFIX",
            "Prefix cannot exceed 8 characters.",
        ));
    }
    if !prefix.is_empty()
        && !prefix
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
    {
        return Err(AppError::bad_request(
            "INVALID_PREFIX",
            "Prefix may only contain letters, numbers, hyphens, and underscores.",
        ));
    }
    if start_num < 1 || end_num < start_num || end_num > 999 {
        return Err(AppError::bad_request(
            "INVALID_BULK_RANGE",
            "Start and end numbers must be between 1 and 999, with end >= start.",
        ));
    }
    if end_num - start_num >= max_batch {
        return Err(AppError::bad_request(
            "INVALID_BULK_RANGE",
            format!("You can add at most {max_batch} tables in a single batch."),
        ));
    }

    let pad_width = if zero_pad {
        end_num.to_string().len().max(2)
    } else {
        0
    };

    let mut codes = Vec::with_capacity((end_num - start_num + 1) as usize);
    for num in start_num..=end_num {
        let num_str = if pad_width > 0 {
            format!("{num:0pad_width$}")
        } else {
            num.to_string()
        };
        let code = format!("{prefix}{num_str}");
        if code.len() > 16 {
            return Err(AppError::bad_request(
                "INVALID_TABLE_CODE",
                format!("Generated table code \"{code}\" exceeds 16 characters."),
            ));
        }
        codes.push(code);
    }
    Ok(codes)
}

fn dedupe_ids(ids: Vec<Uuid>, max_ids: usize) -> AppResult<Vec<Uuid>> {
    if ids.is_empty() {
        return Err(AppError::bad_request("EMPTY_SELECTION", "Select at least one item."));
    }
    if ids.len() > max_ids {
        return Err(AppError::bad_request(
            "TOO_MANY_ITEMS",
            format!("At most {max_ids} items can be updated at once."),
        ));
    }
    let mut seen = HashSet::with_capacity(ids.len());
    let mut unique = Vec::with_capacity(ids.len());
    for id in ids {
        if seen.insert(id) {
            unique.push(id);
        }
    }
    Ok(unique)
}

// =====================================================================
// Transaction Helpers
// =====================================================================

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

async fn ensure_outlet_exists(tx: &mut Transaction<'_, Postgres>, outlet_id: Uuid) -> AppResult<()> {
    let exists: Option<(Uuid,)> = sqlx::query_as("SELECT id FROM outlets WHERE id = $1")
        .bind(outlet_id)
        .fetch_optional(&mut **tx)
        .await?;
    if exists.is_none() {
        return Err(AppError::not_found("OUTLET_NOT_FOUND", "Outlet not found."));
    }
    Ok(())
}

async fn ensure_section_belongs_to_outlet(
    tx: &mut Transaction<'_, Postgres>,
    section_id: Uuid,
    outlet_id: Uuid,
) -> AppResult<()> {
    let valid: Option<(Uuid,)> =
        sqlx::query_as("SELECT id FROM floor_sections WHERE id = $1 AND outlet_id = $2")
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

async fn ensure_unique_section_name(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
    name: &str,
    exclude_id: Option<Uuid>,
) -> AppResult<()> {
    let conflict: Option<(Uuid,)> = sqlx::query_as(
        r#"
        SELECT id FROM floor_sections
        WHERE outlet_id = $1
          AND lower(btrim(name)) = lower(btrim($2))
          AND ($3::uuid IS NULL OR id <> $3)
        LIMIT 1
        "#,
    )
    .bind(outlet_id)
    .bind(name)
    .bind(exclude_id)
    .fetch_optional(&mut **tx)
    .await?;
    if conflict.is_some() {
        return Err(AppError::conflict(
            "SECTION_NAME_IN_USE",
            format!("A dining area named \"{name}\" already exists in this outlet."),
        ));
    }
    Ok(())
}

async fn count_active_orders_for_tables(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
    table_ids: &[Uuid],
) -> AppResult<i64> {
    if table_ids.is_empty() {
        return Ok(0);
    }
    let cnt: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*)::bigint
        FROM orders
        WHERE outlet_id = $1
          AND table_id = ANY($2)
          AND status IN ('HOLD', 'OPEN', 'BILLED')
        "#,
    )
    .bind(outlet_id)
    .bind(table_ids)
    .fetch_one(&mut **tx)
    .await?;
    Ok(cnt)
}

async fn next_section_display_order(tx: &mut Transaction<'_, Postgres>, outlet_id: Uuid) -> AppResult<i16> {
    let max_order: i64 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(display_order), 0)::bigint FROM floor_sections WHERE outlet_id = $1",
    )
    .bind(outlet_id)
    .fetch_one(&mut **tx)
    .await?;
    Ok((max_order + 1).clamp(1, i16::MAX as i64) as i16)
}

async fn next_table_display_order(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
    section_id: Option<Uuid>,
) -> AppResult<i16> {
    let max_order: i64 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(display_order), 0)::bigint FROM dining_tables WHERE outlet_id = $1 AND section_id IS NOT DISTINCT FROM $2",
    )
    .bind(outlet_id)
    .bind(section_id)
    .fetch_one(&mut **tx)
    .await?;
    Ok((max_order + 1).clamp(1, i16::MAX as i64) as i16)
}

// =====================================================================
// Bundle & Read Endpoints
// =====================================================================

pub async fn load_tables_bundle(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
) -> AppResult<TablesBundle> {
    let sections = sqlx::query_as::<_, FloorSectionDto>(
        r#"
        SELECT id, outlet_id, name, service_charge_enabled, service_charge_bps, display_order, is_active, version
        FROM floor_sections
        WHERE outlet_id = $1
        ORDER BY display_order ASC, lower(name) ASC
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
) -> AppResult<Json<FloorplanResponse>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    ensure_outlet_exists(&mut tx, outlet_id).await?;
    let bundle = load_tables_bundle(&mut tx, outlet_id).await?;

    // Active orders grouped by table_id
    let active_order_rows: Vec<(Uuid, i64)> = sqlx::query_as(
        r#"
        SELECT table_id, COUNT(*)::bigint
        FROM orders
        WHERE outlet_id = $1
          AND table_id IS NOT NULL
          AND status IN ('HOLD', 'OPEN', 'BILLED')
        GROUP BY table_id
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;

    // Menu price overrides linked per section
    let override_rows: Vec<(Uuid, i64)> = sqlx::query_as(
        r#"
        SELECT section_id, COUNT(*)::bigint
        FROM menu_item_price_overrides
        WHERE outlet_id = $1
          AND section_id IS NOT NULL
        GROUP BY section_id
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    let mut table_active_orders: BTreeMap<Uuid, i64> = BTreeMap::new();
    for (tid, cnt) in active_order_rows {
        table_active_orders.insert(tid, cnt);
    }

    let mut section_stats: BTreeMap<Uuid, FloorSectionStatsDto> = BTreeMap::new();
    for sec in &bundle.sections {
        section_stats.insert(sec.id, FloorSectionStatsDto::default());
    }
    for (sid, cnt) in override_rows {
        if let Some(st) = section_stats.get_mut(&sid) {
            st.price_override_count = cnt;
        }
    }

    let mut summary = FloorplanSummaryDto {
        total_sections: bundle.sections.len() as i64,
        active_sections: bundle.sections.iter().filter(|s| s.is_active).count() as i64,
        service_charge_sections: bundle
            .sections
            .iter()
            .filter(|s| s.is_active && s.service_charge_enabled)
            .count() as i64,
        ..FloorplanSummaryDto::default()
    };

    for tbl in &bundle.tables {
        let active_orders = table_active_orders.get(&tbl.id).copied().unwrap_or(0);
        let seats = tbl.seat_capacity.unwrap_or(0) as i64;
        summary.total_tables += 1;
        summary.total_seats += seats;
        if tbl.is_active {
            summary.active_tables += 1;
            summary.active_seats += seats;
        }
        if active_orders > 0 {
            summary.tables_with_active_orders += 1;
        }

        if let Some(sid) = tbl.section_id {
            let st = section_stats.entry(sid).or_default();
            st.table_count += 1;
            st.total_seats += seats;
            if tbl.is_active {
                st.active_table_count += 1;
                st.active_seats += seats;
            }
            st.active_order_count += active_orders;
        }
    }

    Ok(Json(FloorplanResponse {
        sections: bundle.sections,
        tables: bundle.tables,
        summary,
        section_stats,
        table_active_orders,
    }))
}

// =====================================================================
// Section Endpoints
// =====================================================================

pub async fn create_section(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<CreateSectionRequest>,
) -> AppResult<(StatusCode, Json<FloorSectionDto>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden(
            "FORBIDDEN",
            "Only owner or manager can edit floor areas.",
        ));
    }
    let name = normalize_section_name(&req.name)?;
    let limits = state.rules.read().await.floorplan_limits();
    let (sc_enabled, sc_bps) = normalize_service_charge(
        req.service_charge_enabled.unwrap_or(false),
        req.service_charge_bps.unwrap_or(0),
        limits.max_service_charge_bps,
    )?;

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    ensure_outlet_exists(&mut tx, outlet_id).await?;
    ensure_unique_section_name(&mut tx, outlet_id, &name, None).await?;

    let display_order = match req.display_order {
        Some(v) if v >= 1 => v,
        _ => next_section_display_order(&mut tx, outlet_id).await?,
    };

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
    .bind(&name)
    .bind(sc_enabled)
    .bind(sc_bps)
    .bind(display_order)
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
    Json(req): Json<UpdateSectionRequest>,
) -> AppResult<Json<FloorSectionDto>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions."));
    }

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let current = sqlx::query_as::<_, FloorSectionDto>(
        r#"
        SELECT id, outlet_id, name, service_charge_enabled, service_charge_bps, display_order, is_active, version
        FROM floor_sections
        WHERE id = $1
        FOR UPDATE
        "#,
    )
    .bind(section_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("SECTION_NOT_FOUND", "Floor area not found."))?;

    if let Some(expected) = req.expected_version
        && expected != current.version
    {
        return Err(AppError::conflict(
            "VERSION_CONFLICT",
            "This floor area was modified by someone else. Refresh and try again.",
        ));
    }

    let next_name = match req.name {
        Some(ref raw) => {
            let clean = normalize_section_name(raw)?;
            if clean.to_lowercase() != current.name.to_lowercase() {
                ensure_unique_section_name(&mut tx, current.outlet_id, &clean, Some(section_id)).await?;
            }
            clean
        }
        None => current.name.clone(),
    };

    let next_sc_enabled = req.service_charge_enabled.unwrap_or(current.service_charge_enabled);
    let raw_sc_bps = req.service_charge_bps.unwrap_or(current.service_charge_bps);
    let limits = state.rules.read().await.floorplan_limits();
    let (sc_enabled, sc_bps) = normalize_service_charge(next_sc_enabled, raw_sc_bps, limits.max_service_charge_bps)?;
    let next_order = req.display_order.unwrap_or(current.display_order).max(0);

    // Avoid needless cursor bump when nothing changed
    if next_name == current.name
        && sc_enabled == current.service_charge_enabled
        && sc_bps == current.service_charge_bps
        && next_order == current.display_order
    {
        tx.commit().await?;
        return Ok(Json(current));
    }

    let dto = sqlx::query_as::<_, FloorSectionDto>(
        r#"
        UPDATE floor_sections SET
          name                   = $2,
          service_charge_enabled = $3,
          service_charge_bps     = $4,
          display_order          = $5,
          version                = version + 1
        WHERE id = $1
        RETURNING id, outlet_id, name, service_charge_enabled, service_charge_bps, display_order, is_active, version
        "#,
    )
    .bind(section_id)
    .bind(&next_name)
    .bind(sc_enabled)
    .bind(sc_bps)
    .bind(next_order)
    .fetch_one(&mut *tx)
    .await?;

    bump_tables_cursor(&mut tx, user.tenant_id, dto.outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(dto.outlet_id, "TABLES_UPDATED");
    Ok(Json(dto))
}

pub async fn set_section_tables_active(
    State(state): State<AppState>,
    user: TenantUser,
    Path(section_id): Path<Uuid>,
    Json(req): Json<SetSectionTablesActiveRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions."));
    }

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let outlet_id: Uuid =
        sqlx::query_scalar("SELECT outlet_id FROM floor_sections WHERE id = $1 FOR UPDATE")
            .bind(section_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| AppError::not_found("SECTION_NOT_FOUND", "Floor area not found."))?;

    let affected = sqlx::query(
        r#"
        UPDATE dining_tables
        SET is_active = $3, version = version + 1
        WHERE outlet_id = $1 AND section_id = $2 AND is_active <> $3
        "#,
    )
    .bind(outlet_id)
    .bind(section_id)
    .bind(req.is_active)
    .execute(&mut *tx)
    .await?
    .rows_affected();

    if affected > 0 {
        bump_tables_cursor(&mut tx, user.tenant_id, outlet_id).await?;
    }
    tx.commit().await?;

    if affected > 0 {
        state.notify_outlet(outlet_id, "TABLES_UPDATED");
    }

    Ok(Json(serde_json::json!({ "affected": affected })))
}

pub async fn reorder_sections(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<ReorderSectionsRequest>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions."));
    }
    let limits = state.rules.read().await.floorplan_limits();
    let ordered_ids = dedupe_ids(req.ordered_ids, limits.max_bulk_action_ids)?;

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    ensure_outlet_exists(&mut tx, outlet_id).await?;

    let valid_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM floor_sections WHERE outlet_id = $1 AND id = ANY($2)",
    )
    .bind(outlet_id)
    .bind(&ordered_ids)
    .fetch_one(&mut *tx)
    .await?;

    if valid_count as usize != ordered_ids.len() {
        return Err(AppError::bad_request(
            "INVALID_SECTION",
            "One or more floor areas do not belong to this outlet.",
        ));
    }

    for (idx, sid) in ordered_ids.iter().enumerate() {
        let order = (idx + 1).min(i16::MAX as usize) as i16;
        sqlx::query(
            "UPDATE floor_sections SET display_order = $2, version = version + 1 WHERE id = $1 AND outlet_id = $3",
        )
        .bind(sid)
        .bind(order)
        .bind(outlet_id)
        .execute(&mut *tx)
        .await?;
    }

    bump_tables_cursor(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "TABLES_UPDATED");
    Ok(StatusCode::NO_CONTENT)
}

pub async fn delete_section(
    State(state): State<AppState>,
    user: TenantUser,
    Path(section_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;

    let outlet_id: Uuid =
        sqlx::query_scalar("SELECT outlet_id FROM floor_sections WHERE id = $1 FOR UPDATE")
            .bind(section_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| AppError::not_found("SECTION_NOT_FOUND", "Floor area not found."))?;

    let table_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*)::bigint FROM dining_tables WHERE section_id = $1")
            .bind(section_id)
            .fetch_one(&mut *tx)
            .await?;

    if table_count > 0 {
        return Err(AppError::conflict(
            "SECTION_HAS_TABLES",
            format!(
                "Cannot delete this area while it still contains {table_count} table(s). Delete or move all tables in this area first."
            ),
        ));
    }

    sqlx::query("DELETE FROM floor_sections WHERE id = $1")
        .bind(section_id)
        .execute(&mut *tx)
        .await?;

    bump_tables_cursor(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "TABLES_UPDATED");
    Ok(StatusCode::NO_CONTENT)
}

// =====================================================================
// Table Endpoints
// =====================================================================

pub async fn create_table(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<CreateTableRequest>,
) -> AppResult<(StatusCode, Json<DiningTableDto>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions."));
    }
    let code = normalize_table_code(&req.table_code)?;
    let max_cap = state.rules.read().await.floorplan_limits().max_seat_capacity;
    let cap = match req.seat_capacity {
        Some(c) => Some(normalize_seat_capacity(c, max_cap)?),
        None => None,
    };

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    ensure_outlet_exists(&mut tx, outlet_id).await?;
    if let Some(sid) = req.section_id {
        ensure_section_belongs_to_outlet(&mut tx, sid, outlet_id).await?;
    }

    let display_order = match req.display_order {
        Some(v) if v >= 1 => v,
        _ => next_table_display_order(&mut tx, outlet_id, req.section_id).await?,
    };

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
    .bind(display_order)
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
) -> AppResult<(StatusCode, Json<BulkCreateTablesResponse>)> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions."));
    }
    let limits = state.rules.read().await.floorplan_limits();
    let codes = generate_bulk_codes(&req.prefix, req.start_num, req.end_num, req.zero_pad, limits.max_bulk_batch)?;
    let cap = match req.seat_capacity {
        Some(c) => Some(normalize_seat_capacity(c, limits.max_seat_capacity)?),
        None => None,
    };

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    ensure_outlet_exists(&mut tx, outlet_id).await?;
    if let Some(sid) = req.section_id {
        ensure_section_belongs_to_outlet(&mut tx, sid, outlet_id).await?;
    }

    let mut next_order = next_table_display_order(&mut tx, outlet_id, req.section_id).await?;
    let mut created_tables = Vec::new();
    let mut skipped_codes = Vec::new();

    for code in codes {
        let inserted = sqlx::query_as::<_, DiningTableDto>(
            r#"
            INSERT INTO dining_tables (id, tenant_id, outlet_id, section_id, table_code, seat_capacity, display_order, is_active, version)
            VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, 1)
            ON CONFLICT (outlet_id, table_code) DO NOTHING
            RETURNING id, outlet_id, section_id, table_code, seat_capacity, display_order, is_active, version
            "#,
        )
        .bind(new_id())
        .bind(user.tenant_id)
        .bind(outlet_id)
        .bind(req.section_id)
        .bind(&code)
        .bind(cap)
        .bind(next_order)
        .fetch_optional(&mut *tx)
        .await?;

        match inserted {
            Some(dto) => {
                next_order = next_order.saturating_add(1);
                created_tables.push(dto);
            }
            None => skipped_codes.push(code),
        }
    }

    let created = created_tables.len();
    let skipped = skipped_codes.len();

    if created > 0 {
        bump_tables_cursor(&mut tx, user.tenant_id, outlet_id).await?;
    }
    tx.commit().await?;

    if created > 0 {
        state.notify_outlet(outlet_id, "TABLES_UPDATED");
    }

    Ok((
        StatusCode::CREATED,
        Json(BulkCreateTablesResponse {
            created,
            skipped,
            skipped_codes,
            tables: created_tables,
        }),
    ))
}

pub async fn update_table(
    State(state): State<AppState>,
    user: TenantUser,
    Path(table_id): Path<Uuid>,
    Json(req): Json<UpdateTableRequest>,
) -> AppResult<Json<DiningTableDto>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions."));
    }

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let current = sqlx::query_as::<_, DiningTableDto>(
        r#"
        SELECT id, outlet_id, section_id, table_code, seat_capacity, display_order, is_active, version
        FROM dining_tables
        WHERE id = $1
        FOR UPDATE
        "#,
    )
    .bind(table_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::not_found("TABLE_NOT_FOUND", "Table not found."))?;

    if let Some(expected) = req.expected_version
        && expected != current.version
    {
        return Err(AppError::conflict(
            "VERSION_CONFLICT",
            "This table was modified by someone else. Refresh and try again.",
        ));
    }

    let next_section_id = match req.section_id {
        Some(Some(sid)) if Some(sid) != current.section_id => {
            ensure_section_belongs_to_outlet(&mut tx, sid, current.outlet_id).await?;
            Some(sid)
        }
        Some(other) => other,
        None => current.section_id,
    };

    let next_code = match req.table_code {
        Some(ref raw) => normalize_table_code(raw)?,
        None => current.table_code.clone(),
    };

    let next_cap = match req.seat_capacity {
        Some(Some(c)) => Some(normalize_seat_capacity(
            c,
            state.rules.read().await.floorplan_limits().max_seat_capacity,
        )?),
        Some(None) => None,
        None => current.seat_capacity,
    };

    let next_order = match req.display_order {
        Some(o) => o.max(0),
        None if next_section_id != current.section_id => {
            next_table_display_order(&mut tx, current.outlet_id, next_section_id).await?
        }
        None => current.display_order,
    };

    let next_active = req.is_active.unwrap_or(current.is_active);

    if next_section_id == current.section_id
        && next_code == current.table_code
        && next_cap == current.seat_capacity
        && next_order == current.display_order
        && next_active == current.is_active
    {
        tx.commit().await?;
        return Ok(Json(current));
    }

    let dto = sqlx::query_as::<_, DiningTableDto>(
        r#"
        UPDATE dining_tables SET
          section_id    = $2,
          table_code    = $3,
          seat_capacity = $4,
          display_order = $5,
          is_active     = $6,
          version       = version + 1
        WHERE id = $1
        RETURNING id, outlet_id, section_id, table_code, seat_capacity, display_order, is_active, version
        "#,
    )
    .bind(table_id)
    .bind(next_section_id)
    .bind(&next_code)
    .bind(next_cap)
    .bind(next_order)
    .bind(next_active)
    .fetch_one(&mut *tx)
    .await?;

    bump_tables_cursor(&mut tx, user.tenant_id, dto.outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(dto.outlet_id, "TABLES_UPDATED");
    Ok(Json(dto))
}

pub async fn reorder_tables(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<ReorderTablesRequest>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions."));
    }
    let limits = state.rules.read().await.floorplan_limits();
    let ordered_ids = dedupe_ids(req.ordered_ids, limits.max_bulk_action_ids)?;

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    ensure_outlet_exists(&mut tx, outlet_id).await?;
    if let Some(sid) = req.section_id {
        ensure_section_belongs_to_outlet(&mut tx, sid, outlet_id).await?;
    }

    let valid_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM dining_tables WHERE outlet_id = $1 AND section_id IS NOT DISTINCT FROM $2 AND id = ANY($3)",
    )
    .bind(outlet_id)
    .bind(req.section_id)
    .bind(&ordered_ids)
    .fetch_one(&mut *tx)
    .await?;

    if valid_count as usize != ordered_ids.len() {
        return Err(AppError::bad_request(
            "INVALID_TABLE",
            "One or more tables do not belong to the selected floor area.",
        ));
    }

    for (idx, tid) in ordered_ids.iter().enumerate() {
        let order = (idx + 1).min(i16::MAX as usize) as i16;
        sqlx::query(
            "UPDATE dining_tables SET display_order = $2, version = version + 1 WHERE id = $1 AND outlet_id = $3 AND section_id IS NOT DISTINCT FROM $4",
        )
        .bind(tid)
        .bind(order)
        .bind(outlet_id)
        .bind(req.section_id)
        .execute(&mut *tx)
        .await?;
    }

    bump_tables_cursor(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "TABLES_UPDATED");
    Ok(StatusCode::NO_CONTENT)
}

pub async fn bulk_table_action(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
    Json(req): Json<BulkTableActionRequest>,
) -> AppResult<Json<serde_json::Value>> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions."));
    }

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    ensure_outlet_exists(&mut tx, outlet_id).await?;

    let affected: u64 = match req {
        BulkTableActionRequest::Move {
            table_ids,
            target_section_id,
        } => {
            let ids = dedupe_ids(table_ids, state.rules.read().await.floorplan_limits().max_bulk_action_ids)?;
            if let Some(sid) = target_section_id {
                ensure_section_belongs_to_outlet(&mut tx, sid, outlet_id).await?;
            }
            let mut next_order = next_table_display_order(&mut tx, outlet_id, target_section_id).await?;
            let mut moved = 0u64;
            for tid in ids {
                let res = sqlx::query(
                    r#"
                    UPDATE dining_tables
                    SET section_id = $3, display_order = $4, version = version + 1
                    WHERE id = $1 AND outlet_id = $2 AND section_id IS DISTINCT FROM $3
                    "#,
                )
                .bind(tid)
                .bind(outlet_id)
                .bind(target_section_id)
                .bind(next_order)
                .execute(&mut *tx)
                .await?;
                if res.rows_affected() > 0 {
                    next_order = next_order.saturating_add(1);
                    moved += res.rows_affected();
                }
            }
            moved
        }
        BulkTableActionRequest::SetCapacity {
            table_ids,
            seat_capacity,
        } => {
            let ids = dedupe_ids(table_ids, state.rules.read().await.floorplan_limits().max_bulk_action_ids)?;
            let cap = match seat_capacity {
                Some(c) => Some(normalize_seat_capacity(
                    c,
                    state.rules.read().await.floorplan_limits().max_seat_capacity,
                )?),
                None => None,
            };
            sqlx::query(
                r#"
                UPDATE dining_tables
                SET seat_capacity = $3, version = version + 1
                WHERE outlet_id = $1 AND id = ANY($2) AND seat_capacity IS DISTINCT FROM $3
                "#,
            )
            .bind(outlet_id)
            .bind(&ids)
            .bind(cap)
            .execute(&mut *tx)
            .await?
            .rows_affected()
        }
        BulkTableActionRequest::SetActive {
            table_ids,
            is_active,
        } => {
            let ids = dedupe_ids(table_ids, state.rules.read().await.floorplan_limits().max_bulk_action_ids)?;
            sqlx::query(
                r#"
                UPDATE dining_tables
                SET is_active = $3, version = version + 1
                WHERE outlet_id = $1 AND id = ANY($2) AND is_active <> $3
                "#,
            )
            .bind(outlet_id)
            .bind(&ids)
            .bind(is_active)
            .execute(&mut *tx)
            .await?
            .rows_affected()
        }
        BulkTableActionRequest::Delete { table_ids } => {
            let ids = dedupe_ids(table_ids, state.rules.read().await.floorplan_limits().max_bulk_action_ids)?;
            let active_orders = count_active_orders_for_tables(&mut tx, outlet_id, &ids).await?;
            if active_orders > 0 {
                return Err(AppError::conflict(
                    "TABLES_IN_USE",
                    format!(
                        "Cannot delete selected tables while {active_orders} active order(s) are open. Close open orders first."
                    ),
                ));
            }
            sqlx::query("DELETE FROM dining_tables WHERE outlet_id = $1 AND id = ANY($2)")
                .bind(outlet_id)
                .bind(&ids)
                .execute(&mut *tx)
                .await?
                .rows_affected()
        }
    };

    if affected > 0 {
        bump_tables_cursor(&mut tx, user.tenant_id, outlet_id).await?;
    }
    tx.commit().await?;

    if affected > 0 {
        state.notify_outlet(outlet_id, "TABLES_UPDATED");
    }

    Ok(Json(serde_json::json!({ "affected": affected })))
}

pub async fn delete_table(
    State(state): State<AppState>,
    user: TenantUser,
    Path(table_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_outlet_devices() {
        return Err(AppError::forbidden("FORBIDDEN", "Insufficient permissions."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;

    let outlet_id: Uuid =
        sqlx::query_scalar("SELECT outlet_id FROM dining_tables WHERE id = $1 FOR UPDATE")
            .bind(table_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| AppError::not_found("TABLE_NOT_FOUND", "Table not found."))?;

    let active_orders = count_active_orders_for_tables(&mut tx, outlet_id, &[table_id]).await?;
    if active_orders > 0 {
        return Err(AppError::conflict(
            "TABLE_HAS_ACTIVE_ORDERS",
            format!(
                "Cannot delete this table while {active_orders} active order(s) are open. Close the bill first."
            ),
        ));
    }

    sqlx::query("DELETE FROM dining_tables WHERE id = $1")
        .bind(table_id)
        .execute(&mut *tx)
        .await?;

    bump_tables_cursor(&mut tx, user.tenant_id, outlet_id).await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "TABLES_UPDATED");
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::rules::FloorplanLimits;

    const DEFAULT_FLOORPLAN_LIMITS: FloorplanLimits = FloorplanLimits {
        max_seat_capacity: 50,
        max_service_charge_bps: 2500,
        max_bulk_batch: 50,
        max_bulk_action_ids: 200,
    };

    #[test]
    fn normalizes_section_names() {
        assert_eq!(normalize_section_name("  AC   Dining ").unwrap(), "AC Dining");
        assert!(normalize_section_name("A").is_err());
        assert!(normalize_section_name(&"X".repeat(61)).is_err());
    }

    #[test]
    fn validates_and_normalizes_table_codes() {
        assert_eq!(normalize_table_code(" t-01 ").unwrap(), "T-01");
        assert_eq!(normalize_table_code("vip_2").unwrap(), "VIP_2");
        assert!(normalize_table_code("").is_err());
        assert!(normalize_table_code("T 1").is_err());
        assert!(normalize_table_code("T@1").is_err());
        assert!(normalize_table_code(&"A".repeat(17)).is_err());
    }

    #[test]
    fn enforces_service_charge_invariant() {
        assert_eq!(normalize_service_charge(false, 500, DEFAULT_FLOORPLAN_LIMITS.max_service_charge_bps).unwrap(), (false, 0));
        assert_eq!(normalize_service_charge(true, 500, DEFAULT_FLOORPLAN_LIMITS.max_service_charge_bps).unwrap(), (true, 500));
        assert!(normalize_service_charge(true, 2600, DEFAULT_FLOORPLAN_LIMITS.max_service_charge_bps).is_err());
        assert!(normalize_service_charge(true, -1, DEFAULT_FLOORPLAN_LIMITS.max_service_charge_bps).is_err());
    }

    #[test]
    fn generates_bulk_table_codes_with_optional_padding() {
        assert_eq!(
            generate_bulk_codes("t", 1, 3, false, DEFAULT_FLOORPLAN_LIMITS.max_bulk_batch).unwrap(),
            vec!["T1", "T2", "T3"]
        );
        assert_eq!(
            generate_bulk_codes("ac-", 1, 10, true, DEFAULT_FLOORPLAN_LIMITS.max_bulk_batch).unwrap(),
            vec!["AC-01", "AC-02", "AC-03", "AC-04", "AC-05", "AC-06", "AC-07", "AC-08", "AC-09", "AC-10"]
        );
        assert!(generate_bulk_codes("T", 1, 51, false, DEFAULT_FLOORPLAN_LIMITS.max_bulk_batch).is_err());
        assert!(generate_bulk_codes("T", 5, 2, false, DEFAULT_FLOORPLAN_LIMITS.max_bulk_batch).is_err());
        assert!(generate_bulk_codes("BAD CODE", 1, 2, false, DEFAULT_FLOORPLAN_LIMITS.max_bulk_batch).is_err());
    }

    #[test]
    fn supports_optional_section_and_seat_capacity() {
        let a: CreateTableRequest = serde_json::from_str(
            r#"{"table_code":"T1"}"#,
        )
        .unwrap();
        assert_eq!(a.section_id, None);
        assert_eq!(a.seat_capacity, None);

        let b: CreateTableRequest = serde_json::from_str(
            r#"{"section_id":"00000000-0000-0000-0000-000000000001","table_code":"T1","capacity":8}"#,
        )
        .unwrap();
        assert_eq!(b.seat_capacity, Some(8));

        let patch_omit: UpdateTableRequest = serde_json::from_str(r#"{"table_code":"T2"}"#).unwrap();
        assert_eq!(patch_omit.section_id, None);
        assert_eq!(patch_omit.seat_capacity, None);

        let patch_clear: UpdateTableRequest =
            serde_json::from_str(r#"{"section_id":null,"seat_capacity":null}"#).unwrap();
        assert_eq!(patch_clear.section_id, Some(None));
        assert_eq!(patch_clear.seat_capacity, Some(None));
    }
}
