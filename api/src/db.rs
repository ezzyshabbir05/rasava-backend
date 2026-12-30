use chrono::{DateTime, Utc};
use serde_json::Value;
use crate::domain::india::{india_fy_code, india_fy_short};
use crate::domain::pricing::format_receipt_number;
use crate::domain::new_id;
use sqlx::postgres::PgPoolOptions;
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::error::AppResult;

pub async fn create_pool(database_url: &str) -> Result<PgPool, sqlx::Error> {
    PgPoolOptions::new()
        .max_connections(20)
        .min_connections(2)
        .connect(database_url)
        .await
}

/// Runs SQLx migrations. In API-serve mode, `ignore_missing = true` ensures rolling back to an
/// older API binary after an additive migration does not crash startup with `VersionMissing`.
pub async fn run_migrations(
    pool: &PgPool,
    ignore_missing: bool,
) -> Result<(), sqlx::migrate::MigrateError> {
    let mut migrator = sqlx::migrate!("./migrations");
    migrator.set_ignore_missing(ignore_missing);
    migrator.run(pool).await
}

/// Returns the latest applied migration version in PostgreSQL (`_sqlx_migrations`), if available.
pub async fn latest_schema_version(pool: &PgPool) -> Option<i64> {
    sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations WHERE success = TRUE")
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
}

/// Begins a transaction scoped strictly to one tenant under PostgreSQL RLS.
pub async fn begin_tenant_tx<'a>(
    pool: &'a PgPool,
    tenant_id: Uuid,
) -> AppResult<Transaction<'a, Postgres>> {
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT set_config('app.is_super_admin', 'false', true), set_config('app.tenant_id', $1, true)")
        .bind(tenant_id.to_string())
        .execute(&mut *tx)
        .await?;
    Ok(tx)
}

/// Begins a transaction with platform admin RLS bypass (call ONLY after verifying admin RBAC).
pub async fn begin_admin_tx<'a>(pool: &'a PgPool) -> AppResult<Transaction<'a, Postgres>> {
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT set_config('app.is_super_admin', 'true', true), set_config('app.tenant_id', '', true)")
        .execute(&mut *tx)
        .await?;
    Ok(tx)
}

/// Generates an atomic, gap-free India FY receipt number (e.g. `RCP-2627-000001`).
pub async fn next_receipt_number(
    tx: &mut Transaction<'_, Postgres>,
    now_utc: DateTime<Utc>,
) -> AppResult<String> {
    let fiscal_year_code = india_fy_code(now_utc);
    let fy_short = india_fy_short(now_utc);
    let seq: (i64,) = sqlx::query_as(
        r#"
        INSERT INTO receipt_sequences (fiscal_year_code, last_sequence)
        VALUES ($1, 1)
        ON CONFLICT (fiscal_year_code)
        DO UPDATE SET last_sequence = receipt_sequences.last_sequence + 1
        RETURNING last_sequence
        "#,
    )
    .bind(&fiscal_year_code)
    .fetch_one(&mut **tx)
    .await?;

    Ok(format_receipt_number(&fy_short, seq.0))
}

#[allow(clippy::too_many_arguments)]
pub async fn record_audit(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Option<Uuid>,
    outlet_id: Option<Uuid>,
    actor_user_id: Option<Uuid>,
    actor_role: Option<&str>,
    action: &str,
    entity_type: &str,
    entity_id: Option<Uuid>,
    metadata: Value,
    ip_address: Option<&str>,
) -> AppResult<()> {
    sqlx::query(
        r#"
        INSERT INTO platform_audit_logs
          (id, tenant_id, outlet_id, actor_user_id, actor_role, action, entity_type, entity_id, metadata, ip_address)
        VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        "#,
    )
    .bind(new_id())
    .bind(tenant_id)
    .bind(outlet_id)
    .bind(actor_user_id)
    .bind(actor_role)
    .bind(action)
    .bind(entity_type)
    .bind(entity_id)
    .bind(metadata)
    .bind(ip_address)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Checks for an existing idempotency response inside a transaction.
pub async fn lookup_idempotency(
    tx: &mut Transaction<'_, Postgres>,
    key: &str,
    endpoint: &str,
    request_hash: &str,
) -> AppResult<Option<(i16, Value)>> {
    let row: Option<(String, String, i16, Value)> = sqlx::query_as(
        r#"
        SELECT endpoint, request_hash, status_code, response_body
        FROM idempotency_keys
        WHERE idempotency_key = $1 AND expires_at > now()
        "#,
    )
    .bind(key)
    .fetch_optional(&mut **tx)
    .await?;

    match row {
        None => Ok(None),
        Some((stored_ep, stored_hash, status, json)) => {
            if stored_ep != endpoint || stored_hash != request_hash {
                return Err(crate::error::AppError::conflict(
                    "IDEMPOTENCY_KEY_REUSED",
                    "Idempotency-Key was already used with a different request payload",
                ));
            }
            Ok(Some((status, json)))
        }
    }
}

pub async fn store_idempotency(
    tx: &mut Transaction<'_, Postgres>,
    key: &str,
    actor_user_id: Option<Uuid>,
    endpoint: &str,
    request_hash: &str,
    status: i16,
    response_body: &Value,
) -> AppResult<()> {
    sqlx::query(
        r#"
        INSERT INTO idempotency_keys
          (idempotency_key, actor_user_id, endpoint, request_hash, status_code, response_body, expires_at)
        VALUES
          ($1, $2, $3, $4, $5, $6, now() + interval '24 hours')
        ON CONFLICT (idempotency_key) DO NOTHING
        "#,
    )
    .bind(key)
    .bind(actor_user_id)
    .bind(endpoint)
    .bind(request_hash)
    .bind(status)
    .bind(response_body)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
