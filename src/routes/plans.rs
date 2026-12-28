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
    pub price_minor: i64,
    pub is_tax_applicable: bool,
    pub gst_rate_bps: i32,
    pub duration_days: i32,
    pub grace_days: i16,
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
          price_minor,
          is_tax_applicable,
          gst_rate_bps,
          duration_days,
          grace_days,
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
