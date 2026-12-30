use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::error::AppResult;

#[derive(Debug, Serialize, FromRow)]
pub struct DiscountDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub name: String,
    pub discount_type: String,
    pub value: i64,
    pub max_discount_minor: Option<i64>,
    pub min_order_minor: i64,
    pub order_types: Vec<String>,
    pub schedule: Option<serde_json::Value>,
    pub requires_manager_approval: bool,
    pub is_active: bool,
    pub version: i64,
    pub updated_at: DateTime<Utc>,
}

pub async fn load_outlet_discounts_tx(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
) -> AppResult<Vec<DiscountDto>> {
    let rows = sqlx::query_as::<_, DiscountDto>(
        r#"
        SELECT id, outlet_id, name, discount_type, value, max_discount_minor,
               min_order_minor, order_types, schedule, requires_manager_approval,
               is_active, version, updated_at
        FROM discounts
        WHERE tenant_id = $1 AND outlet_id = $2
        ORDER BY is_active DESC, name ASC
        "#,
    )
    .bind(tenant_id)
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;
    Ok(rows)
}
