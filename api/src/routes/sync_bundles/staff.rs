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

/// Filters a user's per-outlet permissions down to POS-relevant codes only.
/// Returns `(has_pos_access, pos_permissions)`.
pub fn filter_pos_permissions(is_owner: bool, raw_perms: &[String]) -> (bool, Vec<String>) {
    if is_owner {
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
/// directly from `users` + `user_outlet_access` + `user_outlet_permissions`.
///
/// STRICT HASH-SYNC MINIMIZATION:
///   • Web-only users (no `pos.access`) and inactive/revoked users are COMPLETELY OMITTED
///     so their Argon2id `password_hash` NEVER touches local POS SQLite.
///   • `pos-desktop`'s `save_staff_bundle` replaces `staff_members` atomically and purges
///     any stale local sessions/approvals belonging to omitted users.
///   • The immutable tenant Owner (`users.is_owner = TRUE`) is ALWAYS included on every outlet.
pub async fn load_staff_sync_bundle(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
) -> AppResult<serde_json::Value> {
    let mut roles: Vec<RoleSyncRecord> = Vec::new();
    let mut staff: Vec<StaffSyncRecord> = Vec::new();

    // 1. Always include the immutable tenant Owner
    type OwnerRow = (Uuid, String, String, String, i64);
    let owner_row: Option<OwnerRow> = sqlx::query_as(
        r#"
        SELECT
          u.id,
          u.username,
          u.full_name,
          aa.password,
          GREATEST(1, EXTRACT(EPOCH FROM aa.updated_at)::bigint) AS ver
        FROM users u
        JOIN auth_accounts aa
          ON aa.user_id = u.id
         AND aa.provider_id = 'credential'
         AND aa.password IS NOT NULL
        WHERE u.tenant_id = $1
          AND u.is_owner = TRUE
          AND u.is_active = TRUE
        LIMIT 1
        "#,
    )
    .bind(tenant_id)
    .fetch_optional(&mut **tx)
    .await?;

    if let Some((owner_id, username, full_name, password_hash, ver)) = owner_row {
        roles.push(RoleSyncRecord {
            id: owner_id,
            name: "Owner".to_string(),
            description: "Immutable tenant owner — full control on all outlets".to_string(),
            is_owner_role: true,
            permissions: ALL_PERMISSION_CODES.iter().map(|s| (*s).to_string()).collect(),
            max_discount_bps: 10_000,
            max_void_minor: 100_000_000,
            version: ver,
        });
        staff.push(StaffSyncRecord {
            id: owner_id,
            role_id: owner_id,
            username,
            full_name,
            password_hash,
            is_active: true,
            version: ver,
        });
    }

    // 2. Load active non-owner outlet access rows & their permissions
    let perm_rows: Vec<(Uuid, String)> = sqlx::query_as(
        r#"
        SELECT user_id, permission_code
        FROM user_outlet_permissions
        WHERE tenant_id = $1 AND outlet_id = $2
        ORDER BY permission_code ASC
        "#,
    )
    .bind(tenant_id)
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let mut perms_by_user: BTreeMap<Uuid, Vec<String>> = BTreeMap::new();
    for (uid, code) in perm_rows {
        perms_by_user.entry(uid).or_default().push(code);
    }

    type AccessRow = (Uuid, Uuid, String, String, String, String, i32, i64, i64);
    let access_rows: Vec<AccessRow> = sqlx::query_as(
        r#"
        SELECT
          uoa.id,
          u.id,
          u.username,
          u.full_name,
          aa.password,
          uoa.title,
          uoa.max_discount_bps,
          uoa.max_void_minor,
          uoa.version
        FROM user_outlet_access uoa
        JOIN users u ON u.id = uoa.user_id AND u.tenant_id = uoa.tenant_id
        JOIN auth_accounts aa
          ON aa.user_id = u.id
         AND aa.provider_id = 'credential'
         AND aa.password IS NOT NULL
        WHERE uoa.tenant_id = $1
          AND uoa.outlet_id = $2
          AND uoa.is_active = TRUE
          AND u.is_active = TRUE
          AND u.is_owner = FALSE
        ORDER BY u.full_name ASC, u.username ASC
        "#,
    )
    .bind(tenant_id)
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    for (access_id, user_id, username, full_name, password_hash, title, max_disc, max_void, ver) in
        access_rows
    {
        let raw = perms_by_user.remove(&user_id).unwrap_or_default();
        let (has_pos_access, pos_perms) = filter_pos_permissions(false, &raw);
        if !has_pos_access {
            // Web-only user: NEVER sync their password hash to local POS SQLite.
            continue;
        }
        roles.push(RoleSyncRecord {
            id: access_id,
            name: title,
            description: String::new(),
            is_owner_role: false,
            permissions: pos_perms,
            max_discount_bps: max_disc,
            max_void_minor: max_void,
            version: ver,
        });
        staff.push(StaffSyncRecord {
            id: user_id,
            role_id: access_id,
            username,
            full_name,
            password_hash,
            is_active: true,
            version: ver,
        });
    }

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
