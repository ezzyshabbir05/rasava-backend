use std::collections::{BTreeMap, HashSet};

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use serde::{Deserialize, Serialize};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::auth::permissions::{
    validate_permission_codes, ALL_PERMISSION_CODES, PERMISSION_REGISTRY,
};
use crate::auth::{extract_client_ip, hash_password, TenantUser};
use crate::db::{begin_tenant_tx, record_audit};
use crate::domain::new_id;
use crate::error::{AppError, AppResult};
use crate::services::outlet_defaults::ensure_outlet_defaults;
use crate::state::AppState;

const MAX_CUSTOM_POSITION: i32 = 999;

// =====================================================================
// DTOs
// =====================================================================

#[derive(Debug, Serialize)]
pub struct RoleDto {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    pub position: i32,
    pub is_owner_role: bool,
    pub permissions: Vec<String>,
    pub max_discount_bps: i32,
    pub max_void_minor: i64,
    pub member_count: i64,
    pub version: i64,
}

#[derive(Debug, Deserialize)]
pub struct CreateRoleRequest {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub max_discount_bps: i32,
    #[serde(default)]
    pub max_void_minor: i64,
}

#[derive(Debug, Deserialize)]
pub struct UpdateRoleRequest {
    pub name: Option<String>,
    pub description: Option<String>,
    pub permissions: Option<Vec<String>>,
    pub max_discount_bps: Option<i32>,
    pub max_void_minor: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct ReorderRolesRequest {
    /// Non-owner role IDs ordered from highest rank (first) to lowest rank (last).
    pub role_ids: Vec<Uuid>,
}

#[derive(Debug, Serialize)]
pub struct StaffProfileDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub role_id: Uuid,
    pub role_name: String,
    pub username: String,
    pub full_name: String,
    pub phone: Option<String>,
    pub is_active: bool,
    pub version: i64,
}

#[derive(Debug, Deserialize)]
pub struct CreateStaffRequest {
    pub outlet_id: Uuid,
    pub role_id: Uuid,
    pub username: String,
    pub full_name: String,
    pub phone: Option<String>,
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateStaffRequest {
    pub role_id: Option<Uuid>,
    pub full_name: Option<String>,
    pub phone: Option<String>,
    pub password: Option<String>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Serialize)]
pub struct RoleSyncRecord {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    pub position: i32,
    pub is_owner_role: bool,
    pub permissions: Vec<String>,
    pub max_discount_bps: i32,
    pub max_void_minor: i64,
    pub version: i64,
}

#[derive(Debug, Serialize)]
pub struct StaffSyncRecord {
    pub id: Uuid,
    pub role_id: Uuid,
    pub username: String,
    pub full_name: String,
    pub password_hash: String,
    pub is_active: bool,
    pub version: i64,
}

// =====================================================================
// Helpers
// =====================================================================

async fn bump_staff_cursor(tx: &mut Transaction<'_, Postgres>, outlet_id: Uuid) -> AppResult<i64> {
    let ver: i64 = sqlx::query_scalar(
        "UPDATE outlet_sync_cursors SET staff_version = staff_version + 1 WHERE outlet_id = $1 RETURNING staff_version",
    )
    .bind(outlet_id)
    .fetch_one(&mut **tx)
    .await?;
    Ok(ver)
}

async fn load_roles_internal(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
) -> AppResult<Vec<RoleDto>> {
    type RoleRow = (Uuid, String, String, i32, bool, i32, i64, i64, i64);
    let rows: Vec<RoleRow> = sqlx::query_as(
        r#"
        SELECT
          r.id, r.name, r.description, r.position, r.is_owner_role,
          r.max_discount_bps, r.max_void_minor, r.version,
          COUNT(s.id)::bigint AS member_count
        FROM staff_roles r
        LEFT JOIN staff_members s ON s.role_id = r.id AND s.tenant_id = r.tenant_id
        WHERE r.tenant_id = $1
        GROUP BY r.id
        ORDER BY r.is_owner_role DESC, r.position DESC, r.name ASC
        "#,
    )
    .bind(tenant_id)
    .fetch_all(&mut **tx)
    .await?;

    let perm_rows: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT role_id, permission_code FROM staff_role_permissions WHERE tenant_id = $1 ORDER BY permission_code ASC",
    )
    .bind(tenant_id)
    .fetch_all(&mut **tx)
    .await?;

    let mut perms_by_role: BTreeMap<Uuid, Vec<String>> = BTreeMap::new();
    for (role_id, code) in perm_rows {
        perms_by_role.entry(role_id).or_default().push(code);
    }

    Ok(rows
        .into_iter()
        .map(|r| {
            let is_owner = r.4;
            let permissions = if is_owner {
                ALL_PERMISSION_CODES.iter().map(|s| (*s).to_string()).collect()
            } else {
                perms_by_role.remove(&r.0).unwrap_or_default()
            };
            RoleDto {
                id: r.0,
                name: r.1,
                description: r.2,
                position: r.3,
                is_owner_role: is_owner,
                permissions,
                max_discount_bps: r.5,
                max_void_minor: r.6,
                member_count: r.8,
                version: r.7,
            }
        })
        .collect())
}

async fn load_role_by_id(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    role_id: Uuid,
) -> AppResult<RoleDto> {
    load_roles_internal(tx, tenant_id)
        .await?
        .into_iter()
        .find(|r| r.id == role_id)
        .ok_or_else(|| AppError::not_found("ROLE_NOT_FOUND", "Role not found."))
}

async fn load_staff_internal(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    filter_outlet_id: Option<Uuid>,
    filter_staff_id: Option<Uuid>,
) -> AppResult<Vec<StaffProfileDto>> {
    type StaffRow = (Uuid, Uuid, Uuid, String, String, String, Option<String>, bool, i64);
    let rows: Vec<StaffRow> = match (filter_outlet_id, filter_staff_id) {
        (_, Some(sid)) => {
            sqlx::query_as(
                r#"
                SELECT s.id, s.outlet_id, s.role_id, r.name, s.username::text, s.full_name, s.phone, s.is_active, s.version
                FROM staff_members s
                JOIN staff_roles r ON r.id = s.role_id AND r.tenant_id = s.tenant_id
                WHERE s.tenant_id = $1 AND s.id = $2
                "#,
            )
            .bind(tenant_id)
            .bind(sid)
            .fetch_all(&mut **tx)
            .await?
        }
        (Some(oid), None) => {
            sqlx::query_as(
                r#"
                SELECT s.id, s.outlet_id, s.role_id, r.name, s.username::text, s.full_name, s.phone, s.is_active, s.version
                FROM staff_members s
                JOIN staff_roles r ON r.id = s.role_id AND r.tenant_id = s.tenant_id
                WHERE s.tenant_id = $1 AND s.outlet_id = $2
                ORDER BY s.full_name ASC, s.username ASC
                "#,
            )
            .bind(tenant_id)
            .bind(oid)
            .fetch_all(&mut **tx)
            .await?
        }
        (None, None) => {
            sqlx::query_as(
                r#"
                SELECT s.id, s.outlet_id, s.role_id, r.name, s.username::text, s.full_name, s.phone, s.is_active, s.version
                FROM staff_members s
                JOIN staff_roles r ON r.id = s.role_id AND r.tenant_id = s.tenant_id
                WHERE s.tenant_id = $1
                ORDER BY s.full_name ASC, s.username ASC
                "#,
            )
            .bind(tenant_id)
            .fetch_all(&mut **tx)
            .await?
        }
    };

    Ok(rows
        .into_iter()
        .map(|r| StaffProfileDto {
            id: r.0,
            outlet_id: r.1,
            role_id: r.2,
            role_name: r.3,
            username: r.4,
            full_name: r.5,
            phone: r.6,
            is_active: r.7,
            version: r.8,
        })
        .collect())
}

async fn ensure_role_exists_tx(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    role_id: Uuid,
) -> AppResult<()> {
    let ok: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM staff_roles WHERE id = $1 AND tenant_id = $2)",
    )
    .bind(role_id)
    .bind(tenant_id)
    .fetch_one(&mut **tx)
    .await?;
    if !ok {
        return Err(AppError::bad_request("INVALID_ROLE", "Selected role could not be found."));
    }
    Ok(())
}

async fn ensure_tenant_roles_seeded(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
) -> AppResult<()> {
    let first_outlet: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM outlets WHERE tenant_id = $1 LIMIT 1")
            .bind(tenant_id)
            .fetch_optional(&mut **tx)
            .await?;
    if let Some(oid) = first_outlet {
        ensure_outlet_defaults(tx, tenant_id, oid).await?;
    }
    Ok(())
}

// =====================================================================
// Sync Bundle Loader (called from outlet_config::device_sync_pull)
// =====================================================================

pub async fn load_staff_sync_bundle(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
) -> AppResult<serde_json::Value> {
    let roles = load_roles_internal(tx, tenant_id)
        .await?
        .into_iter()
        .map(|r| RoleSyncRecord {
            id: r.id,
            name: r.name,
            description: r.description,
            position: r.position,
            is_owner_role: r.is_owner_role,
            permissions: r.permissions,
            max_discount_bps: r.max_discount_bps,
            max_void_minor: r.max_void_minor,
            version: r.version,
        })
        .collect::<Vec<_>>();

    type StaffSyncRow = (Uuid, Uuid, String, String, String, bool, i64);
    let staff_rows: Vec<StaffSyncRow> = sqlx::query_as(
        r#"
        SELECT id, role_id, username::text, full_name, password_hash, is_active, version
        FROM staff_members
        WHERE tenant_id = $1 AND outlet_id = $2
        "#,
    )
    .bind(tenant_id)
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let staff: Vec<StaffSyncRecord> = staff_rows
        .into_iter()
        .map(|r| StaffSyncRecord {
            id: r.0,
            role_id: r.1,
            username: r.2,
            full_name: r.3,
            password_hash: r.4,
            is_active: r.5,
            version: r.6,
        })
        .collect();

    Ok(serde_json::json!({
        "roles": roles,
        "staff": staff,
    }))
}

// =====================================================================
// Web Routes — Permissions Registry & Roles CRUD
// =====================================================================

pub async fn list_permissions(_user: TenantUser) -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "permissions": PERMISSION_REGISTRY,
    }))
}

pub async fn list_roles(
    State(state): State<AppState>,
    user: TenantUser,
) -> AppResult<Json<Vec<RoleDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    ensure_tenant_roles_seeded(&mut tx, user.tenant_id).await?;
    let roles = load_roles_internal(&mut tx, user.tenant_id).await?;
    tx.commit().await?;
    Ok(Json(roles))
}

pub async fn create_role(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Json(req): Json<CreateRoleRequest>,
) -> AppResult<(StatusCode, Json<RoleDto>)> {
    if !user.role.can_manage_staff() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can create roles."));
    }
    let name = req.name.trim();
    if name.is_empty() || name.len() > 64 {
        return Err(AppError::bad_request("INVALID_ROLE_NAME", "Role name must be 1–64 characters."));
    }
    if !(0..=10_000).contains(&req.max_discount_bps) {
        return Err(AppError::bad_request(
            "INVALID_DISCOUNT_LIMIT",
            "Discount limit must be between 0% and 100%.",
        ));
    }
    if req.max_void_minor < 0 {
        return Err(AppError::bad_request("INVALID_VOID_LIMIT", "Void limit cannot be negative."));
    }
    let permissions = validate_permission_codes(&req.permissions)?;

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    ensure_tenant_roles_seeded(&mut tx, user.tenant_id).await?;

    let max_non_owner: Option<i32> = sqlx::query_scalar(
        "SELECT MAX(position) FROM staff_roles WHERE tenant_id = $1 AND is_owner_role = FALSE",
    )
    .bind(user.tenant_id)
    .fetch_one(&mut *tx)
    .await?;
    let next_position = (max_non_owner.unwrap_or(0) + 10).min(MAX_CUSTOM_POSITION);

    let role_id = new_id();
    sqlx::query(
        r#"
        INSERT INTO staff_roles
          (id, tenant_id, name, description, position, is_owner_role, max_discount_bps, max_void_minor)
        VALUES ($1, $2, $3, $4, $5, FALSE, $6, $7)
        "#,
    )
    .bind(role_id)
    .bind(user.tenant_id)
    .bind(name)
    .bind(req.description.trim())
    .bind(next_position)
    .bind(req.max_discount_bps)
    .bind(req.max_void_minor)
    .execute(&mut *tx)
    .await?;

    for code in &permissions {
        sqlx::query(
            "INSERT INTO staff_role_permissions (role_id, permission_code, tenant_id) VALUES ($1, $2, $3)",
        )
        .bind(role_id)
        .bind(code)
        .bind(user.tenant_id)
        .execute(&mut *tx)
        .await?;
    }

    let dto = load_role_by_id(&mut tx, user.tenant_id, role_id).await?;
    record_audit(
        &mut tx,
        Some(user.tenant_id),
        None,
        Some(user.user_id),
        Some(user.role.as_str()),
        "ROLE_CREATE",
        "staff_role",
        Some(role_id),
        serde_json::json!({ "name": name, "permissions_count": permissions.len() }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(dto)))
}

pub async fn update_role(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(role_id): Path<Uuid>,
    Json(req): Json<UpdateRoleRequest>,
) -> AppResult<Json<RoleDto>> {
    if !user.role.can_manage_staff() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can update roles."));
    }
    let name = match req.name.as_deref() {
        Some(raw) => {
            let t = raw.trim();
            if t.is_empty() || t.len() > 64 {
                return Err(AppError::bad_request(
                    "INVALID_ROLE_NAME",
                    "Role name must be 1–64 characters.",
                ));
            }
            Some(t.to_string())
        }
        None => None,
    };
    if let Some(d) = req.max_discount_bps
        && !(0..=10_000).contains(&d)
    {
        return Err(AppError::bad_request(
            "INVALID_DISCOUNT_LIMIT",
            "Discount limit must be between 0% and 100%.",
        ));
    }
    if let Some(v) = req.max_void_minor
        && v < 0
    {
        return Err(AppError::bad_request("INVALID_VOID_LIMIT", "Void limit cannot be negative."));
    }
    let validated_perms = match req.permissions.as_deref() {
        Some(codes) => Some(validate_permission_codes(codes)?),
        None => None,
    };

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let existing: Option<(bool,)> = sqlx::query_as(
        "SELECT is_owner_role FROM staff_roles WHERE id = $1 AND tenant_id = $2",
    )
    .bind(role_id)
    .bind(user.tenant_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((is_owner_role,)) = existing else {
        return Err(AppError::not_found("ROLE_NOT_FOUND", "Role not found."));
    };

    let next_max_disc = if is_owner_role { Some(10_000) } else { req.max_discount_bps };
    let next_max_void = if is_owner_role { None } else { req.max_void_minor };

    sqlx::query(
        r#"
        UPDATE staff_roles SET
          name             = COALESCE($2, name),
          description      = COALESCE($3, description),
          max_discount_bps = COALESCE($4, max_discount_bps),
          max_void_minor   = COALESCE($5, max_void_minor),
          version          = version + 1
        WHERE id = $1 AND tenant_id = $6
        "#,
    )
    .bind(role_id)
    .bind(name.as_deref())
    .bind(req.description.as_deref().map(str::trim))
    .bind(next_max_disc)
    .bind(next_max_void)
    .bind(user.tenant_id)
    .execute(&mut *tx)
    .await?;

    if !is_owner_role
        && let Some(perms) = validated_perms
    {
        sqlx::query("DELETE FROM staff_role_permissions WHERE role_id = $1 AND tenant_id = $2")
            .bind(role_id)
            .bind(user.tenant_id)
            .execute(&mut *tx)
            .await?;
        for code in perms {
            sqlx::query(
                "INSERT INTO staff_role_permissions (role_id, permission_code, tenant_id) VALUES ($1, $2, $3)",
            )
            .bind(role_id)
            .bind(code)
            .bind(user.tenant_id)
            .execute(&mut *tx)
            .await?;
        }
    }

    let affected_outlets: Vec<Uuid> = sqlx::query_scalar(
        "SELECT DISTINCT outlet_id FROM staff_members WHERE role_id = $1 AND tenant_id = $2",
    )
    .bind(role_id)
    .bind(user.tenant_id)
    .fetch_all(&mut *tx)
    .await?;
    for oid in &affected_outlets {
        let _ = bump_staff_cursor(&mut tx, *oid).await?;
    }

    let dto = load_role_by_id(&mut tx, user.tenant_id, role_id).await?;
    record_audit(
        &mut tx,
        Some(user.tenant_id),
        None,
        Some(user.user_id),
        Some(user.role.as_str()),
        "ROLE_UPDATE",
        "staff_role",
        Some(role_id),
        serde_json::json!({ "name": dto.name, "is_owner_role": is_owner_role }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    for oid in affected_outlets {
        state.notify_outlet(oid, "STAFF_UPDATED");
    }
    Ok(Json(dto))
}

pub async fn reorder_roles(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Json(req): Json<ReorderRolesRequest>,
) -> AppResult<Json<Vec<RoleDto>>> {
    if !user.role.can_manage_staff() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can reorder roles."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let non_owner_ids: HashSet<Uuid> = sqlx::query_scalar(
        "SELECT id FROM staff_roles WHERE tenant_id = $1 AND is_owner_role = FALSE",
    )
    .bind(user.tenant_id)
    .fetch_all(&mut *tx)
    .await?
    .into_iter()
    .collect();

    if req.role_ids.len() != non_owner_ids.len()
        || req.role_ids.iter().collect::<HashSet<_>>().len() != non_owner_ids.len()
        || !req.role_ids.iter().all(|id| non_owner_ids.contains(id))
    {
        return Err(AppError::bad_request(
            "INVALID_ROLE_ORDER",
            "Provide every non-owner role exactly once when reordering.",
        ));
    }

    let total = req.role_ids.len() as i32;
    for (idx, rid) in req.role_ids.iter().enumerate() {
        let pos = ((total - idx as i32) * 10).clamp(10, MAX_CUSTOM_POSITION);
        sqlx::query(
            "UPDATE staff_roles SET position = $2, version = version + 1 WHERE id = $1 AND tenant_id = $3 AND is_owner_role = FALSE",
        )
        .bind(rid)
        .bind(pos)
        .bind(user.tenant_id)
        .execute(&mut *tx)
        .await?;
    }

    let affected_outlets: Vec<Uuid> = sqlx::query_scalar(
        "SELECT DISTINCT outlet_id FROM staff_members WHERE tenant_id = $1",
    )
    .bind(user.tenant_id)
    .fetch_all(&mut *tx)
    .await?;
    for oid in &affected_outlets {
        let _ = bump_staff_cursor(&mut tx, *oid).await?;
    }

    let roles = load_roles_internal(&mut tx, user.tenant_id).await?;
    record_audit(
        &mut tx,
        Some(user.tenant_id),
        None,
        Some(user.user_id),
        Some(user.role.as_str()),
        "ROLE_REORDER",
        "staff_role",
        None,
        serde_json::json!({ "count": req.role_ids.len() }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    for oid in affected_outlets {
        state.notify_outlet(oid, "STAFF_UPDATED");
    }
    Ok(Json(roles))
}

pub async fn delete_role(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(role_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_staff() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can delete roles."));
    }
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let row: Option<(String, bool)> = sqlx::query_as(
        "SELECT name, is_owner_role FROM staff_roles WHERE id = $1 AND tenant_id = $2",
    )
    .bind(role_id)
    .bind(user.tenant_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((name, is_owner_role)) = row else {
        return Err(AppError::not_found("ROLE_NOT_FOUND", "Role not found."));
    };
    if is_owner_role {
        return Err(AppError::conflict(
            "CANNOT_DELETE_OWNER_ROLE",
            "The Owner role cannot be deleted.",
        ));
    }

    let assigned_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM staff_members WHERE role_id = $1 AND tenant_id = $2",
    )
    .bind(role_id)
    .bind(user.tenant_id)
    .fetch_one(&mut *tx)
    .await?;
    if assigned_count > 0 {
        return Err(AppError::conflict(
            "ROLE_IN_USE",
            format!("Remove this role from {assigned_count} staff member(s) before deleting it."),
        ));
    }

    sqlx::query("DELETE FROM staff_roles WHERE id = $1 AND tenant_id = $2")
        .bind(role_id)
        .bind(user.tenant_id)
        .execute(&mut *tx)
        .await?;

    record_audit(
        &mut tx,
        Some(user.tenant_id),
        None,
        Some(user.user_id),
        Some(user.role.as_str()),
        "ROLE_DELETE",
        "staff_role",
        Some(role_id),
        serde_json::json!({ "name": name }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// =====================================================================
// Web Routes — Outlet-Scoped Staff Members CRUD (1 role per member)
// =====================================================================

pub async fn list_staff(
    State(state): State<AppState>,
    user: TenantUser,
) -> AppResult<Json<Vec<StaffProfileDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let out = load_staff_internal(&mut tx, user.tenant_id, None, None).await?;
    tx.commit().await?;
    Ok(Json(out))
}

pub async fn list_outlet_staff(
    State(state): State<AppState>,
    user: TenantUser,
    Path(outlet_id): Path<Uuid>,
) -> AppResult<Json<Vec<StaffProfileDto>>> {
    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let out = load_staff_internal(&mut tx, user.tenant_id, Some(outlet_id), None).await?;
    tx.commit().await?;
    Ok(Json(out))
}

pub async fn create_staff(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Json(req): Json<CreateStaffRequest>,
) -> AppResult<(StatusCode, Json<StaffProfileDto>)> {
    if !user.role.can_manage_staff() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can add staff."));
    }
    let username = req.username.trim().to_lowercase();
    let full_name = req.full_name.trim();
    if username.len() < 2 || full_name.len() < 2 {
        return Err(AppError::bad_request(
            "INVALID_STAFF",
            "Username and full name must be at least 2 characters.",
        ));
    }
    let pw = req.password.trim();
    if pw.len() < 6 {
        return Err(AppError::bad_request(
            "WEAK_PASSWORD",
            "Staff password must be at least 6 characters.",
        ));
    }
    let password_hash = hash_password(pw)?;

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let outlet_ok: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM outlets WHERE id = $1 AND tenant_id = $2)",
    )
    .bind(req.outlet_id)
    .bind(user.tenant_id)
    .fetch_one(&mut *tx)
    .await?;
    if !outlet_ok {
        return Err(AppError::bad_request(
            "INVALID_OUTLET",
            "Selected outlet does not belong to your business.",
        ));
    }
    ensure_outlet_defaults(&mut tx, user.tenant_id, req.outlet_id).await?;
    ensure_role_exists_tx(&mut tx, user.tenant_id, req.role_id).await?;

    let staff_id = new_id();
    let phone = req.phone.as_deref().map(str::trim).filter(|s| !s.is_empty());
    sqlx::query(
        r#"
        INSERT INTO staff_members (id, tenant_id, outlet_id, role_id, username, full_name, phone, password_hash)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        "#,
    )
    .bind(staff_id)
    .bind(user.tenant_id)
    .bind(req.outlet_id)
    .bind(req.role_id)
    .bind(&username)
    .bind(full_name)
    .bind(phone)
    .bind(&password_hash)
    .execute(&mut *tx)
    .await?;

    let _ = bump_staff_cursor(&mut tx, req.outlet_id).await?;

    let dto = load_staff_internal(&mut tx, user.tenant_id, None, Some(staff_id))
        .await?
        .into_iter()
        .next()
        .ok_or_else(|| AppError::internal("created staff missing"))?;

    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(req.outlet_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        "STAFF_CREATE",
        "staff_profile",
        Some(staff_id),
        serde_json::json!({ "username": username, "role": dto.role_name }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(req.outlet_id, "STAFF_UPDATED");

    Ok((StatusCode::CREATED, Json(dto)))
}

pub async fn update_staff(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(staff_id): Path<Uuid>,
    Json(req): Json<UpdateStaffRequest>,
) -> AppResult<Json<StaffProfileDto>> {
    if !user.role.can_manage_staff() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can update staff."));
    }
    let password_hash = match req.password.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(pw) => {
            if pw.len() < 6 {
                return Err(AppError::bad_request(
                    "WEAK_PASSWORD",
                    "Staff password must be at least 6 characters.",
                ));
            }
            Some(hash_password(pw)?)
        }
        None => None,
    };

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let outlet_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT outlet_id FROM staff_members WHERE id = $1 AND tenant_id = $2",
    )
    .bind(staff_id)
    .bind(user.tenant_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(outlet_id) = outlet_id else {
        return Err(AppError::not_found("STAFF_NOT_FOUND", "Staff member not found."));
    };

    if let Some(rid) = req.role_id {
        ensure_role_exists_tx(&mut tx, user.tenant_id, rid).await?;
    }

    sqlx::query(
        r#"
        UPDATE staff_members SET
          role_id       = COALESCE($2, role_id),
          full_name     = COALESCE($3, full_name),
          phone         = COALESCE($4, phone),
          password_hash = COALESCE($5, password_hash),
          is_active     = COALESCE($6, is_active),
          version       = version + 1
        WHERE id = $1 AND tenant_id = $7
        "#,
    )
    .bind(staff_id)
    .bind(req.role_id)
    .bind(req.full_name.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(req.phone.as_deref().map(str::trim))
    .bind(password_hash.as_deref())
    .bind(req.is_active)
    .bind(user.tenant_id)
    .execute(&mut *tx)
    .await?;

    let _ = bump_staff_cursor(&mut tx, outlet_id).await?;

    let dto = load_staff_internal(&mut tx, user.tenant_id, None, Some(staff_id))
        .await?
        .into_iter()
        .next()
        .ok_or_else(|| AppError::not_found("STAFF_NOT_FOUND", "Staff member not found."))?;

    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(outlet_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        "STAFF_UPDATE",
        "staff_profile",
        Some(staff_id),
        serde_json::json!({ "is_active": dto.is_active, "role": dto.role_name }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "STAFF_UPDATED");

    Ok(Json(dto))
}

pub async fn delete_staff(
    State(state): State<AppState>,
    headers: HeaderMap,
    user: TenantUser,
    Path(staff_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if !user.role.can_manage_staff() {
        return Err(AppError::forbidden("FORBIDDEN", "Only owner or manager can delete staff."));
    }

    let mut tx = begin_tenant_tx(&state.db, user.tenant_id).await?;
    let existing: Option<(Uuid, String)> = sqlx::query_as(
        "SELECT outlet_id, username::text FROM staff_members WHERE id = $1 AND tenant_id = $2",
    )
    .bind(staff_id)
    .bind(user.tenant_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((outlet_id, username)) = existing else {
        return Err(AppError::not_found("STAFF_NOT_FOUND", "Staff member not found."));
    };

    sqlx::query("DELETE FROM staff_members WHERE id = $1 AND tenant_id = $2")
        .bind(staff_id)
        .bind(user.tenant_id)
        .execute(&mut *tx)
        .await?;

    let _ = bump_staff_cursor(&mut tx, outlet_id).await?;

    record_audit(
        &mut tx,
        Some(user.tenant_id),
        Some(outlet_id),
        Some(user.user_id),
        Some(user.role.as_str()),
        "STAFF_DELETE",
        "staff_profile",
        Some(staff_id),
        serde_json::json!({ "username": username }),
        extract_client_ip(&headers).as_deref(),
    )
    .await?;
    tx.commit().await?;
    state.notify_outlet(outlet_id, "STAFF_UPDATED");

    Ok(StatusCode::NO_CONTENT)
}
