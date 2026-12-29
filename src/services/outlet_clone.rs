use serde::{Deserialize, Serialize};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::domain::new_id;
use crate::error::{AppError, AppResult};
use crate::services::catalog_clone::clone_outlet_menu_tx;
use crate::services::outlet_defaults::ensure_outlet_defaults;

#[derive(Debug, Clone, Deserialize, Default)]
pub struct CloneOutletOptions {
    #[serde(default = "default_true")]
    pub copy_settings: bool,
    #[serde(default = "default_true")]
    pub copy_channels_and_payments: bool,
    #[serde(default = "default_true")]
    pub copy_kitchen_stations: bool,
    #[serde(default = "default_true")]
    pub copy_menu: bool,
    #[serde(default)]
    pub copy_floorplan: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
pub struct CloneOutletSummary {
    pub source_outlet_id: Uuid,
    pub target_outlet_id: Uuid,
    pub copied_settings: bool,
    pub copied_channels: i64,
    pub copied_payment_methods: i64,
    pub copied_stations: i64,
    pub copied_menu_items: i64,
    pub copied_price_overrides: i64,
    pub copied_sections: i64,
    pub copied_tables: i64,
}

pub fn outlet_type_recommends_tables(outlet_type: &str) -> bool {
    !matches!(outlet_type, "CLOUD_KITCHEN" | "QSR" | "BAKERY")
}

/// Copies operational configuration, menu overrides, kitchen stations, and optional floorplan
/// from `source_outlet_id` into `target_outlet_id` within the same tenant transaction.
pub async fn clone_outlet_config_tx(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    source_outlet_id: Uuid,
    target_outlet_id: Uuid,
    opts: &CloneOutletOptions,
) -> AppResult<CloneOutletSummary> {
    if source_outlet_id == target_outlet_id {
        return Err(AppError::bad_request(
            "INVALID_CLONE_SOURCE",
            "Source and target outlet must be different.",
        ));
    }

    let source_exists: Option<String> = sqlx::query_scalar(
        "SELECT outlet_type::text FROM outlets WHERE id = $1 AND tenant_id = $2",
    )
    .bind(source_outlet_id)
    .bind(tenant_id)
    .fetch_optional(&mut **tx)
    .await?;
    if source_exists.is_none() {
        return Err(AppError::not_found("SOURCE_OUTLET_NOT_FOUND", "Source outlet not found."));
    }

    let target_type: Option<String> = sqlx::query_scalar(
        "SELECT outlet_type::text FROM outlets WHERE id = $1 AND tenant_id = $2",
    )
    .bind(target_outlet_id)
    .bind(tenant_id)
    .fetch_optional(&mut **tx)
    .await?;
    let Some(target_outlet_type) = target_type else {
        return Err(AppError::not_found("OUTLET_NOT_FOUND", "Target outlet not found."));
    };

    ensure_outlet_defaults(tx, tenant_id, source_outlet_id).await?;
    ensure_outlet_defaults(tx, tenant_id, target_outlet_id).await?;

    let mut summary = CloneOutletSummary {
        source_outlet_id,
        target_outlet_id,
        copied_settings: false,
        copied_channels: 0,
        copied_payment_methods: 0,
        copied_stations: 0,
        copied_menu_items: 0,
        copied_price_overrides: 0,
        copied_sections: 0,
        copied_tables: 0,
    };

    if opts.copy_settings {
        sqlx::query(
            r#"
            UPDATE outlet_settings tgt SET
              gst_registration_type                     = src.gst_registration_type,
              tax_pricing_mode                          = src.tax_pricing_mode,
              rounding_mode                            = src.rounding_mode,
              discount_base                             = src.discount_base,
              kot_prefix                                = src.kot_prefix,
              kot_daily_reset                           = src.kot_daily_reset,
              session_ttl_hours                         = src.session_ttl_hours,
              kds_warning_minutes                           = src.kds_warning_minutes,
              kds_overdue_minutes                           = src.kds_overdue_minutes,
              default_credit_term_days                  = src.default_credit_term_days,
              block_overdue_credit                      = src.block_overdue_credit,
              version                                   = tgt.version + 1
            FROM outlet_settings src
            WHERE src.outlet_id = $1 AND tgt.outlet_id = $2
            "#,
        )
        .bind(source_outlet_id)
        .bind(target_outlet_id)
        .execute(&mut **tx)
        .await?;
        summary.copied_settings = true;
    }

    if opts.copy_channels_and_payments {
        let ch = sqlx::query(
            r#"
            INSERT INTO outlet_order_channels (outlet_id, order_channel_code, tenant_id, is_enabled, display_order)
            SELECT $2, order_channel_code, tenant_id, is_enabled, display_order
            FROM outlet_order_channels
            WHERE outlet_id = $1
            ON CONFLICT (outlet_id, order_channel_code) DO UPDATE SET
              is_enabled = EXCLUDED.is_enabled,
              display_order = EXCLUDED.display_order
            "#,
        )
        .bind(source_outlet_id)
        .bind(target_outlet_id)
        .execute(&mut **tx)
        .await?;
        summary.copied_channels = ch.rows_affected() as i64;

        let pm = sqlx::query(
            r#"
            INSERT INTO outlet_payment_methods (outlet_id, payment_method_code, tenant_id, is_enabled, display_order)
            SELECT $2, payment_method_code, tenant_id, is_enabled, display_order
            FROM outlet_payment_methods
            WHERE outlet_id = $1
            ON CONFLICT (outlet_id, payment_method_code) DO UPDATE SET
              is_enabled = EXCLUDED.is_enabled,
              display_order = EXCLUDED.display_order
            "#,
        )
        .bind(source_outlet_id)
        .bind(target_outlet_id)
        .execute(&mut **tx)
        .await?;
        summary.copied_payment_methods = pm.rows_affected() as i64;
    }

    if opts.copy_kitchen_stations {
        let st = sqlx::query(
            r#"
            INSERT INTO kitchen_stations (id, tenant_id, outlet_id, code, name, display_order, is_active)
            SELECT gen_random_uuid(), tenant_id, $2, code, name, display_order, is_active
            FROM kitchen_stations
            WHERE outlet_id = $1
            ON CONFLICT (outlet_id, code) DO UPDATE SET
              name = EXCLUDED.name,
              display_order = EXCLUDED.display_order,
              is_active = EXCLUDED.is_active
            "#,
        )
        .bind(source_outlet_id)
        .bind(target_outlet_id)
        .execute(&mut **tx)
        .await?;
        summary.copied_stations = st.rows_affected() as i64;
    }

    if opts.copy_menu {
        let (items, prices) = clone_outlet_menu_tx(
            tx,
            tenant_id,
            source_outlet_id,
            target_outlet_id,
        )
        .await?;
        summary.copied_menu_items = items;
        summary.copied_price_overrides = prices;
    }

    if opts.copy_floorplan && outlet_type_recommends_tables(&target_outlet_type) {
        let sections: Vec<(Uuid, String, bool, i32, i16, bool)> = sqlx::query_as(
            "SELECT id, name, service_charge_enabled, service_charge_bps, display_order, is_active FROM floor_sections WHERE outlet_id = $1 ORDER BY display_order ASC",
        )
        .bind(source_outlet_id)
        .fetch_all(&mut **tx)
        .await?;

        for (src_sec_id, name, sc_on, sc_bps, order, active) in sections {
            let new_sec_id: Uuid = sqlx::query_scalar(
                r#"
                INSERT INTO floor_sections (id, tenant_id, outlet_id, name, service_charge_enabled, service_charge_bps, display_order, is_active)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                ON CONFLICT (outlet_id, name) DO UPDATE SET
                  service_charge_enabled = EXCLUDED.service_charge_enabled,
                  service_charge_bps = EXCLUDED.service_charge_bps,
                  display_order = EXCLUDED.display_order,
                  is_active = EXCLUDED.is_active
                RETURNING id
                "#,
            )
            .bind(new_id())
            .bind(tenant_id)
            .bind(target_outlet_id)
            .bind(&name)
            .bind(sc_on)
            .bind(sc_bps)
            .bind(order)
            .bind(active)
            .fetch_one(&mut **tx)
            .await?;
            summary.copied_sections += 1;

            let tables: Vec<(String, Option<i16>, i16, bool)> = sqlx::query_as(
                "SELECT table_code, seat_capacity, display_order, is_active FROM dining_tables WHERE section_id = $1 ORDER BY display_order ASC",
            )
            .bind(src_sec_id)
            .fetch_all(&mut **tx)
            .await?;
            for (code, cap, t_order, t_active) in tables {
                sqlx::query(
                    r#"
                    INSERT INTO dining_tables (id, tenant_id, outlet_id, section_id, table_code, seat_capacity, display_order, is_active)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                    ON CONFLICT (outlet_id, table_code) DO NOTHING
                    "#,
                )
                .bind(new_id())
                .bind(tenant_id)
                .bind(target_outlet_id)
                .bind(Some(new_sec_id))
                .bind(&code)
                .bind(cap)
                .bind(t_order)
                .bind(t_active)
                .execute(&mut **tx)
                .await?;
                summary.copied_tables += 1;
            }
        }

        // Also clone unassigned tables (section_id IS NULL)
        let ungrouped_tables: Vec<(String, Option<i16>, i16, bool)> = sqlx::query_as(
            "SELECT table_code, seat_capacity, display_order, is_active FROM dining_tables WHERE outlet_id = $1 AND section_id IS NULL ORDER BY display_order ASC",
        )
        .bind(source_outlet_id)
        .fetch_all(&mut **tx)
        .await?;
        for (code, cap, t_order, t_active) in ungrouped_tables {
            sqlx::query(
                r#"
                INSERT INTO dining_tables (id, tenant_id, outlet_id, section_id, table_code, seat_capacity, display_order, is_active)
                VALUES ($1, $2, $3, NULL, $4, $5, $6, $7)
                ON CONFLICT (outlet_id, table_code) DO NOTHING
                "#,
            )
            .bind(new_id())
            .bind(tenant_id)
            .bind(target_outlet_id)
            .bind(&code)
            .bind(cap)
            .bind(t_order)
            .bind(t_active)
            .execute(&mut **tx)
            .await?;
            summary.copied_tables += 1;
        }
    }

    sqlx::query(
        r#"
        UPDATE outlet_sync_cursors SET
          settings_version = settings_version + 1,
          catalog_version = catalog_version + CASE WHEN $2 THEN 1 ELSE 0 END,
          tables_version = tables_version + CASE WHEN $3 THEN 1 ELSE 0 END,
          updated_at = now()
        WHERE outlet_id = $1
        "#,
    )
    .bind(target_outlet_id)
    .bind(opts.copy_menu)
    .bind(opts.copy_floorplan)
    .execute(&mut **tx)
    .await?;

    Ok(summary)
}
