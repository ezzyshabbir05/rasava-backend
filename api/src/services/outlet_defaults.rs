use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::domain::new_id;
use crate::error::AppResult;

/// Idempotently seeds sensible India-first defaults for a tenant & outlet.
pub async fn ensure_outlet_defaults(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    outlet_id: Uuid,
) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO outlet_sync_cursors (outlet_id, tenant_id) VALUES ($1, $2) ON CONFLICT (outlet_id) DO NOTHING",
    )
    .bind(outlet_id)
    .bind(tenant_id)
    .execute(&mut **tx)
    .await?;

    sqlx::query(
        "INSERT INTO outlet_settings (outlet_id, tenant_id) VALUES ($1, $2) ON CONFLICT (outlet_id) DO NOTHING",
    )
    .bind(outlet_id)
    .bind(tenant_id)
    .execute(&mut **tx)
    .await?;

    for (code, label, req_tbl, req_addr, req_ph, order) in [
        ("DINE_IN", "Dine-In", true, false, false, 1i16),
        ("TAKEAWAY", "Takeaway", false, false, false, 2i16),
        ("DELIVERY", "Delivery", false, true, true, 3i16),
    ] {
        sqlx::query(
            r#"
            INSERT INTO order_channels (id, tenant_id, code, label, requires_table, requires_address, requires_phone, display_order)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            ON CONFLICT (tenant_id, code) DO NOTHING
            "#,
        )
        .bind(new_id())
        .bind(tenant_id)
        .bind(code)
        .bind(label)
        .bind(req_tbl)
        .bind(req_addr)
        .bind(req_ph)
        .bind(order)
        .execute(&mut **tx)
        .await?;
    }

    let outlet_type: String = sqlx::query_scalar(
        "SELECT outlet_type::text FROM outlets WHERE id = $1",
    )
    .bind(outlet_id)
    .fetch_optional(&mut **tx)
    .await?
    .unwrap_or_else(|| "DINE_IN".into());
    let dine_in_default = !matches!(outlet_type.as_str(), "CLOUD_KITCHEN" | "QSR" | "BAKERY");

    for (code, order, default_enabled) in [
        ("DINE_IN", 1i16, dine_in_default),
        ("TAKEAWAY", 2i16, true),
        ("DELIVERY", 3i16, true),
    ] {
        sqlx::query(
            r#"
            INSERT INTO outlet_order_channels (outlet_id, order_channel_code, tenant_id, is_enabled, display_order)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (outlet_id, order_channel_code) DO NOTHING
            "#,
        )
        .bind(outlet_id)
        .bind(code)
        .bind(tenant_id)
        .bind(default_enabled)
        .bind(order)
        .execute(&mut **tx)
        .await?;
    }

    for (code, name, is_credit_account, req_ref, req_cust, order) in [
        ("CASH", "Cash", false, false, false, 1i16),
        ("UPI", "UPI", false, true, false, 2i16),
        ("CARD", "Card", false, true, false, 3i16),
        ("CREDIT", "Credit / Khata", true, false, true, 4i16),
        ("COMP", "Complimentary", false, false, false, 5i16),
    ] {
        sqlx::query(
            r#"
            INSERT INTO payment_methods (id, tenant_id, code, name, is_credit_account, requires_reference, requires_customer, display_order)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            ON CONFLICT (tenant_id, code) DO NOTHING
            "#,
        )
        .bind(new_id())
        .bind(tenant_id)
        .bind(code)
        .bind(name)
        .bind(is_credit_account)
        .bind(req_ref)
        .bind(req_cust)
        .bind(order)
        .execute(&mut **tx)
        .await?;

        sqlx::query(
            r#"
            INSERT INTO outlet_payment_methods (outlet_id, payment_method_code, tenant_id, is_enabled, display_order)
            VALUES ($1, $2, $3, TRUE, $4)
            ON CONFLICT (outlet_id, payment_method_code) DO NOTHING
            "#,
        )
        .bind(outlet_id)
        .bind(code)
        .bind(tenant_id)
        .bind(order)
        .execute(&mut **tx)
        .await?;
    }

    for (code, name, order) in [
        ("MAIN", "Main Kitchen", 1i16),
        ("TANDOOR", "Tandoor", 2i16),
        ("BAR", "Bar & Beverages", 3i16),
        ("DESSERT", "Desserts", 4i16),
    ] {
        sqlx::query(
            r#"
            INSERT INTO kitchen_stations (id, tenant_id, outlet_id, code, name, display_order)
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (outlet_id, code) DO NOTHING
            "#,
        )
        .bind(new_id())
        .bind(tenant_id)
        .bind(outlet_id)
        .bind(code)
        .bind(name)
        .bind(order)
        .execute(&mut **tx)
        .await?;
    }

    for (reason, order) in [
        ("Guest changed mind", 1i16),
        ("Wrong item punched", 2i16),
        ("Out of stock", 3i16),
        ("Duplicate order", 4i16),
        ("Delayed preparation", 5i16),
    ] {
        sqlx::query(
            r#"
            INSERT INTO cancellation_reasons (id, tenant_id, reason, display_order)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (tenant_id, reason) DO NOTHING
            "#,
        )
        .bind(new_id())
        .bind(tenant_id)
        .bind(reason)
        .bind(order)
        .execute(&mut **tx)
        .await?;
    }

    let existing_presets: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM cooking_instruction_presets WHERE tenant_id = $1 AND outlet_id IS NULL",
    )
    .bind(tenant_id)
    .fetch_one(&mut **tx)
    .await?;
    if existing_presets == 0 {
        for (i, label) in ["Jain", "No Onion / Garlic", "Less Spicy", "Extra Spicy", "No Sugar", "Kids Mild"]
            .iter()
            .enumerate()
        {
            sqlx::query(
                "INSERT INTO cooking_instruction_presets (id, tenant_id, outlet_id, label, display_order) VALUES ($1, $2, NULL, $3, $4)",
            )
            .bind(new_id())
            .bind(tenant_id)
            .bind(*label)
            .bind(i as i16 + 1)
            .execute(&mut **tx)
            .await?;
        }
    }

    for (name, desc, is_owner, perms, max_disc, max_void) in [
        (
            "Owner",
            "Full control across every outlet action",
            true,
            &[][..],
            10_000_i32,
            100_000_000_i64,
        ),
        (
            "Manager",
            "Daily ops, discounts, voids, refunds & reports",
            false,
            &[
                "web.access",
                "web.overview.view",
                "web.operations.view",
                "web.menu.manage",
                "web.inventory.manage",
                "web.procurement.manage",
                "web.reports.view",
                "web.crm.manage",
                "web.floorplan.manage",
                "web.audit.view",
                "pos.access",
                "pos.order",
                "pos.settle",
                "pos.reprint",
                "pos.reopen",
                "pos.discount",
                "pos.waive_charge",
                "pos.comp",
                "pos.void_item",
                "pos.cancel_bill",
                "pos.refund",
                "kds.manage",
                "customers.manage",
                "reservations.manage",
                "menu.manage",
                "inventory.manage",
                "reports.view",
                "settings.manage",
            ][..],
            5_000_i32,
            500_000_i64,
        ),
        (
            "Biller",
            "Order punching, billing & payments",
            false,
            &[
                "pos.access",
                "pos.order",
                "pos.settle",
                "pos.reprint",
                "pos.discount",
                "customers.manage",
                "reservations.manage",
            ][..],
            1_000_i32,
            0_i64,
        ),
        (
            "Captain",
            "Table orders & KOT punching",
            false,
            &["pos.access", "pos.order", "kds.manage", "reservations.manage"][..],
            0_i32,
            0_i64,
        ),
        (
            "Chef",
            "Kitchen Display (KDS) only",
            false,
            &["pos.access", "kds.manage"][..],
            0_i32,
            0_i64,
        ),
    ] {
        let inserted_id: Option<Uuid> = sqlx::query_scalar(
            r#"
            INSERT INTO staff_roles
              (id, tenant_id, name, description, is_owner_role, max_discount_bps, max_void_minor)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            ON CONFLICT (tenant_id, name) DO NOTHING
            RETURNING id
            "#,
        )
        .bind(new_id())
        .bind(tenant_id)
        .bind(name)
        .bind(desc)
        .bind(is_owner)
        .bind(max_disc)
        .bind(max_void)
        .fetch_optional(&mut **tx)
        .await?;

        if let Some(role_id) = inserted_id
            && !is_owner
        {
            for code in perms {
                sqlx::query(
                    "INSERT INTO staff_role_permissions (role_id, permission_code, tenant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
                )
                .bind(role_id)
                .bind(*code)
                .bind(tenant_id)
                .execute(&mut **tx)
                .await?;
            }
        }
    }

    Ok(())
}
