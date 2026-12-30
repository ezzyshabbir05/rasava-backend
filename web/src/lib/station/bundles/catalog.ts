import type { PoolClient } from 'pg';

function num(v: string | number | null | undefined): number {
  return Number(v ?? 0);
}
function numOpt(v: string | number | null | undefined): number | null {
  return v === null || v === undefined ? null : Number(v);
}
function isoOpt(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

async function autoRestoreAvailabilityTx(client: PoolClient, outletId: string): Promise<number> {
  const r1 = await client.query(
    `UPDATE menu_items SET is_available = TRUE, auto_turn_on_at = NULL, version = version + 1
     WHERE outlet_id = $1 AND is_available = FALSE AND auto_turn_on_at IS NOT NULL AND auto_turn_on_at <= now()`,
    [outletId],
  );
  const r2 = await client.query(
    `UPDATE menu_item_variations SET is_available = TRUE, auto_turn_on_at = NULL, version = version + 1
     WHERE outlet_id = $1 AND is_available = FALSE AND auto_turn_on_at IS NOT NULL AND auto_turn_on_at <= now()`,
    [outletId],
  );
  const r3 = await client.query(
    `UPDATE addon_options SET is_available = TRUE, auto_turn_on_at = NULL, version = version + 1
     WHERE outlet_id = $1 AND is_available = FALSE AND auto_turn_on_at IS NOT NULL AND auto_turn_on_at <= now()`,
    [outletId],
  );
  const total = (r1.rowCount ?? 0) + (r2.rowCount ?? 0) + (r3.rowCount ?? 0);
  if (total > 0) {
    await client.query(
      'UPDATE outlet_sync_cursors SET catalog_version = catalog_version + 1 WHERE outlet_id = $1',
      [outletId],
    );
  }
  return total;
}

export async function loadCatalogBundle(
  client: PoolClient,
  tenantId: string,
  outletId: string,
) {
  await autoRestoreAvailabilityTx(client, outletId);

  const catRes = await client.query(
    `SELECT id, outlet_id, name, description, image_url, default_kitchen_station,
            default_gst_rate_bps, availability_schedule, display_order, is_active,
            version::text AS version
     FROM menu_categories
     WHERE tenant_id = $1 AND outlet_id = $2
     ORDER BY display_order ASC, name ASC`,
    [tenantId, outletId],
  );
  const grpRes = await client.query(
    `SELECT ag.id, ag.outlet_id, ag.name, ag.is_required, ag.max_choices, ag.allow_repeat,
            ag.is_active, ag.version::text AS version,
            (SELECT COUNT(DISTINCT l.menu_item_id)::text FROM menu_item_addon_groups l WHERE l.addon_group_id = ag.id) AS used_by_count
     FROM addon_groups ag
     WHERE ag.tenant_id = $1 AND ag.outlet_id = $2
     ORDER BY ag.name ASC`,
    [tenantId, outletId],
  );
  const optRes = await client.query(
    `SELECT id, outlet_id, addon_group_id, name, dietary_type,
            price_minor::text AS price_minor, is_default, is_available, auto_turn_on_at,
            is_active, display_order, version::text AS version
     FROM addon_options
     WHERE tenant_id = $1 AND outlet_id = $2
     ORDER BY display_order ASC, name ASC`,
    [tenantId, outletId],
  );
  const linkRes = await client.query(
    `SELECT id, outlet_id, menu_item_id, menu_item_variation_id, addon_group_id, display_order
     FROM menu_item_addon_groups
     WHERE tenant_id = $1 AND outlet_id = $2
     ORDER BY display_order ASC`,
    [tenantId, outletId],
  );
  const itemRes = await client.query(
    `SELECT mi.id, mi.outlet_id, mi.category_id, mc.name AS category_name, mi.name, mi.short_code,
            mi.kot_print_name, mi.barcode, mi.mrp_minor::text AS mrp_minor,
            mi.description, mi.image_url, mi.item_kind, mi.dietary_type, mi.tags,
            mi.order_types, mi.prep_time_minutes, mi.allow_decimals, mi.unit_label,
            mi.base_price_minor::text AS base_price_minor,
            mi.packing_charge_minor::text AS packing_charge_minor,
            mi.packing_charge_mode, mi.gst_rate_bps, mi.is_tax_inclusive,
            mi.hsn_sac_code, mi.kitchen_station, mi.availability_schedule, mi.has_variations,
            mi.is_favorite, mi.is_discountable, mi.is_open_price, mi.is_available, mi.auto_turn_on_at,
            mi.direct_inventory_item_id, mi.display_order, mi.is_active,
            mi.version::text AS version
     FROM menu_items mi
     JOIN menu_categories mc ON mc.id = mi.category_id
     WHERE mi.tenant_id = $1 AND mi.outlet_id = $2
     ORDER BY mc.display_order ASC, mi.display_order ASC, mi.name ASC`,
    [tenantId, outletId],
  );
  const varRes = await client.query(
    `SELECT id, outlet_id, menu_item_id, name, short_code, barcode,
            mrp_minor::text AS mrp_minor, price_minor::text AS price_minor,
            packing_charge_minor::text AS packing_charge_minor,
            gst_rate_bps, kitchen_station, is_default, is_available, auto_turn_on_at,
            is_active, display_order, version::text AS version
     FROM menu_item_variations
     WHERE tenant_id = $1 AND outlet_id = $2
     ORDER BY display_order ASC, name ASC`,
    [tenantId, outletId],
  );
  const ovrRes = await client.query(
    `SELECT id, outlet_id, menu_item_id, menu_item_variation_id, section_id, channel_code,
            price_minor::text AS price_minor
     FROM menu_item_price_overrides
     WHERE outlet_id = $1`,
    [outletId],
  );

  return {
    categories: catRes.rows.map((r) => ({ ...r, version: num(r.version) })),
    addon_groups: grpRes.rows.map((r) => ({
      ...r,
      version: num(r.version),
      used_by_count: num(r.used_by_count),
    })),
    addon_options: optRes.rows.map((r) => ({
      ...r,
      price_minor: num(r.price_minor),
      auto_turn_on_at: isoOpt(r.auto_turn_on_at),
      version: num(r.version),
    })),
    menu_item_addon_groups: linkRes.rows,
    items: itemRes.rows.map((r) => ({
      ...r,
      mrp_minor: numOpt(r.mrp_minor),
      base_price_minor: num(r.base_price_minor),
      packing_charge_minor: num(r.packing_charge_minor),
      auto_turn_on_at: isoOpt(r.auto_turn_on_at),
      version: num(r.version),
    })),
    menu_item_variations: varRes.rows.map((r) => ({
      ...r,
      mrp_minor: numOpt(r.mrp_minor),
      price_minor: num(r.price_minor),
      packing_charge_minor: numOpt(r.packing_charge_minor),
      auto_turn_on_at: isoOpt(r.auto_turn_on_at),
      version: num(r.version),
    })),
    price_overrides: ovrRes.rows.map((r) => ({
      ...r,
      price_minor: num(r.price_minor),
    })),
  };
}
