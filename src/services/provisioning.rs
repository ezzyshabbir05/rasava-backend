use rand::Rng;
use serde::Serialize;
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::auth::hash_password;
use crate::domain::new_id;
use crate::error::{AppError, AppResult};
use crate::services::outlet_defaults::ensure_outlet_defaults;

const TEMP_PW_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";

#[derive(Debug, Clone, Serialize)]
pub struct ProvisionedStaffInfo {
    pub staff_id: Uuid,
    pub username: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub generated_password: Option<String>,
}

/// Cryptographically random temporary password formatted `Rsv-XXXX-XXXX`.
pub fn generate_temp_password() -> String {
    let mut rng = rand::thread_rng();
    let mut chunk = |n: usize| -> String {
        (0..n)
            .map(|_| {
                let idx = rng.gen_range(0..TEMP_PW_ALPHABET.len());
                TEMP_PW_ALPHABET[idx] as char
            })
            .collect()
    };
    format!("Rsv-{}-{}", chunk(4), chunk(4))
}

/// Generates a random temporary password for a newly provisioned POS staff account.
pub fn generate_staff_password() -> String {
    let mut rng = rand::thread_rng();
    let mut chunk = |n: usize| -> String {
        (0..n)
            .map(|_| {
                let idx = rng.gen_range(0..TEMP_PW_ALPHABET.len());
                TEMP_PW_ALPHABET[idx] as char
            })
            .collect()
    };
    format!("Pos-{}-{}", chunk(4), chunk(4))
}

/// Generates a clean login email `<slug>-<4digits>@<domain>` from the restaurant name.
pub fn generate_owner_email(business_name: &str, domain: &str) -> String {
    let mut slug: String = business_name
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    while slug.contains("--") {
        slug = slug.replace("--", "-");
    }
    let slug = slug.trim_matches('-');
    let short_slug = if slug.is_empty() {
        "restaurant".to_string()
    } else {
        slug.chars().take(24).collect()
    };
    let mut rng = rand::thread_rng();
    let suffix: u16 = rng.gen_range(1000..=9999);
    let clean_domain = domain.trim().trim_start_matches('@').to_ascii_lowercase();
    let final_domain = if clean_domain.is_empty() { "rasava.in" } else { &clean_domain };
    format!("{short_slug}-{suffix}@{final_domain}")
}

/// Ensures the given outlet has at least one active POS staff account assigned to it.
/// - If the outlet already has active assigned staff, returns the first one unchanged.
/// - Else if the tenant already has an active `Owner` super-role staff profile, assigns it to this outlet.
/// - Else creates a new `Owner` super-role staff account with a generated temporary password and assigns it.
pub async fn ensure_outlet_owner_staff_tx(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
    owner_name: &str,
    owner_phone: Option<&str>,
    preferred_password: Option<&str>,
) -> AppResult<ProvisionedStaffInfo> {
    ensure_outlet_defaults(tx, tenant_id, outlet_id).await?;

    // 1. Outlet already has active staff assigned.
    let existing_for_outlet: Option<(Uuid, String)> = sqlx::query_as(
        r#"
        SELECT sp.id, sp.username::text
        FROM staff_members sp
        JOIN staff_member_outlets soa ON soa.staff_member_id = sp.id
        WHERE soa.outlet_id = $1 AND sp.is_active = TRUE
        ORDER BY sp.created_at ASC
        LIMIT 1
        "#,
    )
    .bind(outlet_id)
    .fetch_optional(&mut **tx)
    .await?;

    if let Some((staff_id, username)) = existing_for_outlet {
        return Ok(ProvisionedStaffInfo {
            staff_id,
            username,
            generated_password: None,
        });
    }

    // 2. Reuse existing active tenant Owner super-role staff profile when adding additional outlets.
    let existing_owner_staff: Option<(Uuid, String)> = sqlx::query_as(
        r#"
        SELECT sp.id, sp.username::text
        FROM staff_members sp
        JOIN staff_roles r ON r.id = sp.role_id
        WHERE sp.tenant_id = $1 AND sp.is_active = TRUE AND r.is_super_role = TRUE
        ORDER BY sp.created_at ASC
        LIMIT 1
        "#,
    )
    .bind(tenant_id)
    .fetch_optional(&mut **tx)
    .await?;

    if let Some((staff_id, username)) = existing_owner_staff {
        sqlx::query(
            "INSERT INTO staff_member_outlets (staff_member_id, outlet_id, tenant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        )
        .bind(staff_id)
        .bind(outlet_id)
        .bind(tenant_id)
        .execute(&mut **tx)
        .await?;

        sqlx::query(
            "UPDATE outlet_sync_cursors SET staff_version = staff_version + 1, updated_at = now() WHERE outlet_id = $1",
        )
        .bind(outlet_id)
        .execute(&mut **tx)
        .await?;

        return Ok(ProvisionedStaffInfo {
            staff_id,
            username,
            generated_password: None,
        });
    }

    // 3. Create brand-new Owner super-role POS staff account.
    let owner_role_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM staff_roles WHERE tenant_id = $1 AND (is_super_role = TRUE OR lower(name) = 'owner') ORDER BY is_super_role DESC LIMIT 1",
    )
    .bind(tenant_id)
    .fetch_one(&mut **tx)
    .await?;

    let mut username = "owner".to_string();
    let taken: Option<(Uuid,)> = sqlx::query_as(
        "SELECT id FROM staff_members WHERE tenant_id = $1 AND lower(username::text) = lower($2)",
    )
    .bind(tenant_id)
    .bind(&username)
    .fetch_optional(&mut **tx)
    .await?;
    if taken.is_some() {
        let short = new_id().simple().to_string();
        username = format!("owner-{}", short[short.len() - 4..].to_ascii_lowercase());
    }

    let raw_password = preferred_password
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(str::to_string)
        .unwrap_or_else(generate_staff_password);
    let password_hash = hash_password(&raw_password)?;
    let staff_id = new_id();
    let display_name = if owner_name.trim().len() >= 2 {
        owner_name.trim()
    } else {
        "Outlet Owner"
    };

    sqlx::query(
        r#"
        INSERT INTO staff_members
          (id, tenant_id, username, full_name, phone, role_id, password_hash, is_active)
        VALUES
          ($1, $2, $3, $4, $5, $6, $7, TRUE)
        "#,
    )
    .bind(staff_id)
    .bind(tenant_id)
    .bind(&username)
    .bind(display_name)
    .bind(owner_phone.map(str::trim).filter(|s| !s.is_empty()))
    .bind(owner_role_id)
    .bind(&password_hash)
    .execute(&mut **tx)
    .await?;

    sqlx::query(
        "INSERT INTO staff_member_outlets (staff_member_id, outlet_id, tenant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
    )
    .bind(staff_id)
    .bind(outlet_id)
    .bind(tenant_id)
    .execute(&mut **tx)
    .await?;

    sqlx::query(
        "UPDATE outlet_sync_cursors SET staff_version = staff_version + 1, updated_at = now() WHERE outlet_id = $1",
    )
    .bind(outlet_id)
    .execute(&mut **tx)
    .await?;

    Ok(ProvisionedStaffInfo {
        staff_id,
        username,
        generated_password: Some(raw_password),
    })
}

/// Ensures none of the given outlets would be left with zero active staff accounts
/// if `excluding_staff_id` is disabled, deleted, or unassigned.
pub async fn ensure_outlets_keep_active_staff_tx(
    tx: &mut Transaction<'_, Postgres>,
    outlet_ids: &[Uuid],
    excluding_staff_id: Uuid,
) -> AppResult<()> {
    for &oid in outlet_ids {
        // Lock the outlet row to serialize concurrent staff deletions/deactivations.
        let _lock: Option<(Uuid,)> = sqlx::query_as("SELECT id FROM outlets WHERE id = $1 FOR UPDATE")
            .bind(oid)
            .fetch_optional(&mut **tx)
            .await?;

        let remaining: i64 = sqlx::query_scalar(
            r#"
            SELECT COUNT(DISTINCT sp.id)::bigint
            FROM staff_members sp
            JOIN staff_member_outlets soa ON soa.staff_member_id = sp.id
            WHERE soa.outlet_id = $1
              AND sp.is_active = TRUE
              AND sp.id <> $2
            "#,
        )
        .bind(oid)
        .bind(excluding_staff_id)
        .fetch_one(&mut **tx)
        .await?;

        if remaining < 1 {
            return Err(AppError::conflict(
                "LAST_STAFF_REQUIRED",
                "At least one active staff account is required for each outlet. The last account cannot be deleted or disabled.",
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_valid_temp_passwords_and_email() {
        let pw = generate_temp_password();
        assert!(pw.starts_with("Rsv-"));
        assert_eq!(pw.len(), 13);

        let staff_pw = generate_staff_password();
        assert!(staff_pw.starts_with("Pos-"));
        assert_eq!(staff_pw.len(), 13);

        let email = generate_owner_email("Spice Garden & Grill!", "rasava.in");
        assert!(email.starts_with("spice-garden-grill-"));
        assert!(email.ends_with("@rasava.in"));
    }
}
