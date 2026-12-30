use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::domain::new_id;
use crate::error::{AppError, AppResult};

#[allow(clippy::too_many_arguments)]
pub async fn record_station_event(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
    station_id: Uuid,
    event_type: &str,
    hostname: Option<&str>,
    hardware_id_hash: Option<&str>,
    ip_address: Option<&str>,
    actor_user_id: Option<Uuid>,
    actor_role: Option<&str>,
    reason: Option<&str>,
) -> AppResult<()> {
    sqlx::query(
        r#"
        INSERT INTO master_station_events
          (id, tenant_id, outlet_id, station_id, event_type,
           hostname, hardware_id_hash, ip_address, actor_user_id, actor_role, reason)
        VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        "#,
    )
    .bind(new_id())
    .bind(tenant_id)
    .bind(outlet_id)
    .bind(station_id)
    .bind(event_type)
    .bind(hostname)
    .bind(hardware_id_hash)
    .bind(ip_address)
    .bind(actor_user_id)
    .bind(actor_role)
    .bind(reason)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn record_pairing_attempt(
    pool: &sqlx::PgPool,
    action: &str,
    ip: &str,
    prefix: Option<&str>,
    outcome: &str,
    outlet_id: Option<Uuid>,
) {
    let _ = sqlx::query(
        "INSERT INTO pairing_attempts (id, action, ip_address, code_prefix, outcome, outlet_id) VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(new_id())
    .bind(action)
    .bind(ip)
    .bind(prefix)
    .bind(outcome)
    .bind(outlet_id)
    .execute(pool)
    .await;
}

pub async fn check_pairing_rate_limit(
    pool: &sqlx::PgPool,
    action: &str,
    ip: &str,
    window_mins: i32,
    max_failed: i64,
    max_total: i64,
) -> AppResult<()> {
    let (failed_cnt, total_cnt): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
          COUNT(*) FILTER (WHERE outcome <> 'SUCCESS')::bigint,
          COUNT(*)::bigint
        FROM pairing_attempts
        WHERE action = $1
          AND ip_address = $2
          AND created_at > now() - make_interval(mins => $3::int)
        "#,
    )
    .bind(action)
    .bind(ip)
    .bind(window_mins)
    .fetch_one(pool)
    .await?;

    if failed_cnt >= max_failed || total_cnt >= max_total {
        return Err(AppError::too_many_requests(
            "PAIRING_RATE_LIMITED",
            "Too many pairing attempts from this network. Please wait a few minutes and try again.",
        ));
    }
    Ok(())
}
