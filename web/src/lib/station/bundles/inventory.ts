import type { PoolClient } from 'pg';

export async function loadInventoryBundle(client: PoolClient, outletId: string) {
  const modeRes = await client.query<{ inventory_mode: string }>(
    'SELECT inventory_mode FROM outlet_settings WHERE outlet_id = $1',
    [outletId],
  );
  if ((modeRes.rows[0]?.inventory_mode ?? 'DISABLED') !== 'TRACKED') {
    return null;
  }

  const itemRes = await client.query<{
    id: string;
    name: string;
    category: string;
    item_class: string;
    base_unit_code: string;
    current_stock_th: string;
    reorder_level_th: string;
    avg_unit_cost_mp: string;
    track_expiry: boolean;
    version: string;
  }>(
    `SELECT id, name, category, item_class, base_unit_code,
            current_stock_th::text AS current_stock_th,
            reorder_level_th::text AS reorder_level_th,
            avg_unit_cost_mp::text AS avg_unit_cost_mp,
            track_expiry, version::text AS version
     FROM inventory_items
     WHERE outlet_id = $1 AND is_active = TRUE`,
    [outletId],
  );
  const unitRes = await client.query<{
    inventory_item_id: string;
    unit_code: string;
    factor_to_base_th: string;
  }>(
    `SELECT inventory_item_id, unit_code, factor_to_base_th::text AS factor_to_base_th
     FROM inventory_item_units WHERE outlet_id = $1`,
    [outletId],
  );
  const recRes = await client.query<{
    id: string;
    target_type: string;
    target_id: string;
    yield_qty_th: string;
    yield_unit_code: string;
    version: string;
  }>(
    `SELECT id, target_type, target_id,
            yield_qty_th::text AS yield_qty_th,
            yield_unit_code, version::text AS version
     FROM recipes WHERE outlet_id = $1 AND is_active = TRUE`,
    [outletId],
  );
  const lineRes = await client.query<{
    recipe_id: string;
    inventory_item_id: string;
    unit_code: string;
    input_qty_th: string;
    base_qty_th: string;
    yield_loss_bps: number;
  }>(
    `SELECT recipe_id, inventory_item_id, unit_code,
            input_qty_th::text AS input_qty_th,
            base_qty_th::text AS base_qty_th,
            yield_loss_bps
     FROM recipe_lines WHERE outlet_id = $1`,
    [outletId],
  );

  const seen = new Set<string>();
  const inventoryItems = [];
  for (const m of itemRes.rows) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    inventoryItems.push({
      id: m.id,
      name: m.name,
      category: m.category,
      item_class: m.item_class,
      base_unit_code: m.base_unit_code,
      cloud_stock_th: Number(m.current_stock_th),
      reorder_level_th: Number(m.reorder_level_th),
      avg_unit_cost_mp: Number(m.avg_unit_cost_mp),
      track_expiry: Boolean(m.track_expiry),
      version: Number(m.version),
    });
  }

  return {
    inventory_items: inventoryItems,
    inventory_item_units: unitRes.rows.map((u) => ({
      inventory_item_id: u.inventory_item_id,
      unit_code: u.unit_code,
      factor_to_base_th: Number(u.factor_to_base_th),
    })),
    recipes: recRes.rows.map((r) => ({
      id: r.id,
      target_type: r.target_type,
      target_id: r.target_id,
      yield_qty_th: Number(r.yield_qty_th),
      yield_unit_code: r.yield_unit_code,
      version: Number(r.version),
    })),
    recipe_lines: lineRes.rows.map((l) => ({
      recipe_id: l.recipe_id,
      inventory_item_id: l.inventory_item_id,
      unit_code: l.unit_code,
      input_qty_th: Number(l.input_qty_th),
      base_qty_th: Number(l.base_qty_th),
      yield_loss_bps: Number(l.yield_loss_bps),
    })),
  };
}
