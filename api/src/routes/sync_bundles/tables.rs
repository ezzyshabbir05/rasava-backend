use serde::Serialize;
use sqlx::{FromRow, Postgres, Transaction};
use uuid::Uuid;

use crate::error::AppResult;

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct FloorSectionDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub name: String,
    pub display_order: i16,
    pub is_active: bool,
    pub version: i64,
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct DiningTableDto {
    pub id: Uuid,
    pub outlet_id: Uuid,
    pub section_id: Option<Uuid>,
    pub table_code: String,
    pub seat_capacity: Option<i16>,
    pub display_order: i16,
    pub is_active: bool,
    pub version: i64,
}

#[derive(Debug, Serialize)]
pub struct TablesBundle {
    pub sections: Vec<FloorSectionDto>,
    pub tables: Vec<DiningTableDto>,
}

pub async fn load_tables_bundle(
    tx: &mut Transaction<'_, Postgres>,
    outlet_id: Uuid,
) -> AppResult<TablesBundle> {
    let sections = sqlx::query_as::<_, FloorSectionDto>(
        r#"
        SELECT id, outlet_id, name, display_order, is_active, version
        FROM floor_sections
        WHERE outlet_id = $1
        ORDER BY display_order ASC, lower(name) ASC
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    let tables = sqlx::query_as::<_, DiningTableDto>(
        r#"
        SELECT id, outlet_id, section_id, table_code, seat_capacity, display_order, is_active, version
        FROM dining_tables
        WHERE outlet_id = $1
        ORDER BY display_order ASC, table_code ASC
        "#,
    )
    .bind(outlet_id)
    .fetch_all(&mut **tx)
    .await?;

    Ok(TablesBundle { sections, tables })
}
