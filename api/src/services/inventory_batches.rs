use chrono::{Datelike, NaiveDate, Utc};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::error::AppResult;

/// Indian financial year short label (e.g. `26-27`) in IST (UTC+05:30).
pub fn current_fy_label() -> String {
    let ist = Utc::now() + chrono::Duration::minutes(330);
    let y = ist.year();
    let m = ist.month();
    let start = if m >= 4 { y } else { y - 1 };
    format!("{:02}-{:02}", start % 100, (start + 1) % 100)
}

/// Race-free sequential document numbering per `(outlet_id, doc_type, fiscal_year)`.
/// Example: `next_doc_number_tx(&mut tx, tenant, outlet, "GRN", "GRN").await?` -> `"GRN/26-27/0001"`.
pub async fn next_doc_number_tx(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
    doc_type: &str,
    prefix: &str,
) -> AppResult<String> {
    let fy = current_fy_label();
    let seq: i64 = sqlx::query_scalar(
        r#"
        INSERT INTO outlet_doc_sequences (tenant_id, outlet_id, doc_type, fiscal_year, last_seq)
        VALUES ($1, $2, $3, $4, 1)
        ON CONFLICT (outlet_id, doc_type, fiscal_year)
        DO UPDATE SET last_seq = outlet_doc_sequences.last_seq + 1
        RETURNING last_seq
        "#,
    )
    .bind(tenant_id)
    .bind(outlet_id)
    .bind(doc_type)
    .bind(&fy)
    .fetch_one(&mut **tx)
    .await?;
    Ok(format!("{prefix}/{fy}/{seq:04}"))
}

/// Resolves the authenticated user's display name (`users.full_name`) for audit trails.
pub async fn lookup_actor_name_tx(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
    fallback_role: &str,
) -> String {
    sqlx::query_scalar::<_, String>("SELECT full_name FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_optional(&mut **tx)
        .await
        .ok()
        .flatten()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback_role.to_string())
}

/// Depletes `stock_batches.remaining_qty_th` in strict FEFO order (earliest expiry first, NULL expiry last).
/// If `preferred_batch_id` is supplied, depletes that batch first before continuing FEFO.
/// Never errors when batches are insufficient so billing / offline sync stay unblocked.
pub async fn consume_fefo_batches_tx(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
    item_id: Uuid,
    base_qty_th: i64,
    preferred_batch_id: Option<Uuid>,
) -> AppResult<Vec<(Uuid, i64)>> {
    let mut remaining = base_qty_th.max(0);
    let mut consumed = Vec::new();
    if remaining == 0 {
        return Ok(consumed);
    }

    if let Some(bid) = preferred_batch_id {
        let avail: Option<i64> = sqlx::query_scalar(
            "SELECT remaining_qty_th FROM stock_batches WHERE id = $1 AND outlet_id = $2 AND inventory_item_id = $3 AND remaining_qty_th > 0 FOR UPDATE",
        )
        .bind(bid)
        .bind(outlet_id)
        .bind(item_id)
        .fetch_optional(&mut **tx)
        .await?;
        if let Some(a) = avail {
            let take = a.min(remaining);
            if take > 0 {
                sqlx::query("UPDATE stock_batches SET remaining_qty_th = remaining_qty_th - $2 WHERE id = $1")
                    .bind(bid)
                    .bind(take)
                    .execute(&mut **tx)
                    .await?;
                consumed.push((bid, take));
                remaining -= take;
            }
        }
    }

    if remaining == 0 {
        return Ok(consumed);
    }

    let batches: Vec<(Uuid, i64)> = sqlx::query_as(
        r#"
        SELECT id, remaining_qty_th
        FROM stock_batches
        WHERE outlet_id = $1 AND inventory_item_id = $2 AND remaining_qty_th > 0
          AND ($3::uuid IS NULL OR id <> $3)
        ORDER BY expiry_date ASC NULLS LAST, created_at ASC
        FOR UPDATE
        "#,
    )
    .bind(outlet_id)
    .bind(item_id)
    .bind(preferred_batch_id)
    .fetch_all(&mut **tx)
    .await?;

    for (bid, avail) in batches {
        if remaining <= 0 {
            break;
        }
        let take = avail.min(remaining);
        if take <= 0 {
            continue;
        }
        sqlx::query("UPDATE stock_batches SET remaining_qty_th = remaining_qty_th - $2 WHERE id = $1")
            .bind(bid)
            .bind(take)
            .execute(&mut **tx)
            .await?;
        consumed.push((bid, take));
        remaining -= take;
    }

    Ok(consumed)
}

/// Restores quantity to a specific batch (or the newest batch for an item on refund restock).
pub async fn restore_batch_qty_tx(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
    item_id: Uuid,
    batch_id: Option<Uuid>,
    qty_th: i64,
) -> AppResult<()> {
    if qty_th <= 0 {
        return Ok(());
    }
    let target = match batch_id {
        Some(bid) => Some(bid),
        None => sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM stock_batches WHERE outlet_id = $1 AND inventory_item_id = $2 ORDER BY expiry_date DESC NULLS LAST, created_at DESC LIMIT 1",
        )
        .bind(outlet_id)
        .bind(item_id)
        .fetch_optional(&mut **tx)
        .await?,
    };
    if let Some(bid) = target {
        sqlx::query("UPDATE stock_batches SET remaining_qty_th = LEAST(received_qty_th, remaining_qty_th + $2) WHERE id = $1")
            .bind(bid)
            .bind(qty_th)
            .execute(&mut **tx)
            .await?;
    }
    Ok(())
}

/// Automatically marks packaged menu items back to available when restock lifts stock > 0
/// (only if they were auto-disabled by zero stock). Returns count of dishes restored.
pub async fn auto_restore_dishes_for_item_tx(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
    inventory_item_id: Uuid,
    new_stock_th: i64,
) -> AppResult<u64> {
    if new_stock_th <= 0 {
        return Ok(0);
    }
    let was_auto: bool = sqlx::query_scalar(
        "SELECT auto_disabled_by_stock FROM inventory_items WHERE id = $1 AND outlet_id = $2",
    )
    .bind(inventory_item_id)
    .bind(outlet_id)
    .fetch_optional(&mut **tx)
    .await?
    .unwrap_or(false);
    if !was_auto {
        return Ok(0);
    }
    let res = sqlx::query(
        "UPDATE menu_items SET is_available = TRUE, auto_turn_on_at = NULL, version = version + 1 WHERE outlet_id = $1 AND direct_inventory_item_id = $2 AND is_available = FALSE",
    )
    .bind(outlet_id)
    .bind(inventory_item_id)
    .execute(&mut **tx)
    .await?;
    sqlx::query("UPDATE inventory_items SET auto_disabled_by_stock = FALSE WHERE id = $1")
        .bind(inventory_item_id)
        .execute(&mut **tx)
        .await?;
    if res.rows_affected() > 0 {
        sqlx::query("UPDATE outlet_sync_cursors SET catalog_version = catalog_version + 1 WHERE outlet_id = $1")
            .bind(outlet_id)
            .execute(&mut **tx)
            .await?;
    }
    Ok(res.rows_affected())
}

/// Convenience helper for adding days to today (IST) for prep-batch shelf life defaults.
pub fn default_expiry_date(shelf_life_days: Option<i32>) -> Option<NaiveDate> {
    let days = shelf_life_days.filter(|&d| d > 0)?;
    let ist_today = (Utc::now() + chrono::Duration::minutes(330)).date_naive();
    Some(ist_today + chrono::Duration::days(days as i64))
}
