use axum::extract::State;
use axum::Json;
use serde::Serialize;
use sqlx::FromRow;
use uuid::Uuid;

use crate::error::AppResult;
use crate::state::AppState;

#[derive(Debug, Serialize, FromRow)]
pub struct PlanDto {
    pub id: Uuid,
    pub code: String,
    pub name: String,
    pub description: String,
    pub billing_cycle: String,
    pub price_minor: i64,
    pub currency_code: String,
    pub is_tax_applicable: bool,
    pub gst_rate_bps: i32,
    pub paid_months: i16,
    pub bonus_months: i16,
    pub total_months: i32,
    pub grace_days: i16,
    pub max_master_terminals: Option<i16>,
    pub max_secondary_terminals: Option<i16>,
    pub max_captain_devices: Option<i16>,
    pub max_kds_devices: Option<i16>,
    pub is_active: bool,
}

pub async fn list_plans(State(state): State<AppState>) -> AppResult<Json<Vec<PlanDto>>> {
    let plans = sqlx::query_as::<_, PlanDto>(
        r#"
        SELECT
          id,
          code,
          name,
          description,
          billing_cycle::text AS billing_cycle,
          price_minor,
          currency_code::text AS currency_code,
          is_tax_applicable,
          gst_rate_bps,
          paid_months,
          bonus_months,
          (paid_months + bonus_months)::int AS total_months,
          grace_days,
          max_master_terminals,
          max_secondary_terminals,
          max_captain_devices,
          max_kds_devices,
          is_active
        FROM license_plans
        WHERE is_active = TRUE
        ORDER BY sort_order ASC, price_minor ASC
        "#,
    )
    .fetch_all(&state.db)
    .await?;

    Ok(Json(plans))
}
