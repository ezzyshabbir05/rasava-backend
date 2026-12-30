use std::collections::BTreeMap;

use serde::Serialize;
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::auth::permissions::ALL_PERMISSION_CODES;
use crate::error::AppResult;

#[derive(Debug, Serialize)]
pub struct RoleSyncRecord {
    pub id: Uuid,
    pub name: String,
    pub description: String,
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

/// Filters a role's full permission list down to POS-relevant codes only.
/// Returns `(has_pos_access, pos_permissions)`.
pub fn filter_pos_permissions(is_owner_role: bool, raw_perms: &[String]) -> (bool, Vec<String>) {
    if is_owner_role {
        return (
            true,
            ALL_PERMISSION_CODES.iter().map(|s| (*s).to_string()).collect(),
        );
    }
    let has_pos_access = raw_perms.iter().any(|p| p == "pos.access");
    let pos_perms: Vec<String> = raw_perms
        .iter()
        .filter(|p| ALL_PERMISSION_CODES.contains(&p.as_str()))
        .cloned()
        .collect();
    (has_pos_access, pos_perms)
}

/// Builds the backward-compatible `staff_bundle` for offline POS SQLite sync
/// directly from the universal identity tables (`users` + `auth_accounts` + `user_outlet_assignments`).
pub async fn load_staff_sync_bundle(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
) -> AppResult<serde_json::Value> {
    type RoleRow = (Uuid, String, String, bool, i32, i64, i64);
    let role_rows: Vec<RoleRow> = sqlx::query_as(
        r#"
        SELECT id, name, description, is_owner_role, max_discount_bps, max_void_minor, version
        FROM staff_roles
        WHERE tenant_id = $1
        ORDER BY is_owner_role DESC, name ASC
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

    let mut pos_enabled_roles: BTreeMap<Uuid, bool> = BTreeMap::new();
    let roles: Vec<RoleSyncRecord> = role_rows
        .into_iter()
        .map(|r| {
            let raw = perms_by_role.remove(&r.0).unwrap_or_default();
            let (has_pos_access, pos_perms) = filter_pos_permissions(r.3, &raw);
            pos_enabled_roles.insert(r.0, has_pos_access);
            RoleSyncRecord {
                id: r.0,
                name: r.1,
                description: r.2,
                is_owner_role: r.3,
                permissions: pos_perms,
                max_discount_bps: r.4,
                max_void_minor: r.5,
                version: r.6,
            }
        })
        .collect();

    type StaffSyncRow = (Uuid, Uuid, String, String, String, bool, i64);
    let staff_rows: Vec<StaffSyncRow> = sqlx::query_as(
        r#"
        SELECT
          u.id,
          uoa.role_id,
          u.username,
          u.full_name,
          aa.password,
          (u.is_active AND uoa.is_active) AS is_active,
          uoa.version
        FROM user_outlet_assignments uoa
        JOIN users u ON u.id = uoa.user_id
        JOIN auth_accounts aa
          ON aa.user_id = u.id
         AND aa.provider_id = 'credential'
         AND aa.password IS NOT NULL
        WHERE uoa.tenant_id = $1
          AND uoa.outlet_id = $2
        ORDER BY u.full_name ASC, u.username ASC
        "#,
    )
    .bind(tenant_id)
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let staff: Vec<StaffSyncRecord> = staff_rows
        .into_iter()
        .map(|r| {
            let role_allows_pos = pos_enabled_roles.get(&r.1).copied().unwrap_or(false);
            StaffSyncRecord {
                id: r.0,
                role_id: r.1,
                username: r.2,
                full_name: r.3,
                password_hash: r.4,
                // Keep inactive/non-POS records explicitly false so POS purges any stale local session.
                is_active: r.5 && role_allows_pos,
                version: r.6,
            }
        })
        .collect();

    Ok(serde_json::json!({
        "roles": roles,
        "staff": staff,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_pos_permissions_and_access_gate_correctly() {
        let (owner_ok, owner_perms) = filter_pos_permissions(true, &[]);
        assert!(owner_ok);
        assert_eq!(owner_perms.len(), ALL_PERMISSION_CODES.len());

        let (web_only_ok, web_only_perms) = filter_pos_permissions(
            false,
            &["web.access".into(), "web.reports.view".into()],
        );
        assert!(!web_only_ok);
        assert!(web_only_perms.is_empty());

        let (cashier_ok, cashier_perms) = filter_pos_permissions(
            false,
            &[
                "pos.access".into(),
                "pos.order".into(),
                "pos.settle".into(),
                "web.access".into(),
                "web.overview.view".into(),
            ],
        );
        assert!(cashier_ok);
        assert_eq!(cashier_perms, vec!["pos.order", "pos.settle"]);
    }
}
