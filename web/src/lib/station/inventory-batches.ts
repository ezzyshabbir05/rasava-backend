import type { PoolClient } from 'pg';

export async function consumeFefoBatchesTx(
  client: PoolClient,
  outletId: string,
  itemId: string,
  baseQtyTh: number,
  preferredBatchId: string | null,
): Promise<Array<[string, number]>> {
  let remaining = Math.max(0, Math.trunc(baseQtyTh));
  const consumed: Array<[string, number]> = [];
  if (remaining === 0) return consumed;

  if (preferredBatchId) {
    const res = await client.query<{ remaining_qty_th: string }>(
      `SELECT remaining_qty_th::text AS remaining_qty_th
       FROM stock_batches
       WHERE id = $1 AND outlet_id = $2 AND inventory_item_id = $3 AND remaining_qty_th > 0
       FOR UPDATE`,
      [preferredBatchId, outletId, itemId],
    );
    const avail = Number(res.rows[0]?.remaining_qty_th ?? 0);
    const take = Math.min(avail, remaining);
    if (take > 0) {
      await client.query(
        'UPDATE stock_batches SET remaining_qty_th = remaining_qty_th - $2 WHERE id = $1',
        [preferredBatchId, take],
      );
      consumed.push([preferredBatchId, take]);
      remaining -= take;
    }
  }

  if (remaining === 0) return consumed;

  const batches = await client.query<{ id: string; remaining_qty_th: string }>(
    `SELECT id, remaining_qty_th::text AS remaining_qty_th
     FROM stock_batches
     WHERE outlet_id = $1 AND inventory_item_id = $2 AND remaining_qty_th > 0
       AND ($3::uuid IS NULL OR id <> $3)
     ORDER BY expiry_date ASC NULLS LAST, created_at ASC
     FOR UPDATE`,
    [outletId, itemId, preferredBatchId],
  );

  for (const row of batches.rows) {
    if (remaining <= 0) break;
    const avail = Number(row.remaining_qty_th);
    const take = Math.min(avail, remaining);
    if (take <= 0) continue;
    await client.query(
      'UPDATE stock_batches SET remaining_qty_th = remaining_qty_th - $2 WHERE id = $1',
      [row.id, take],
    );
    consumed.push([row.id, take]);
    remaining -= take;
  }

  return consumed;
}

export async function restoreBatchQtyTx(
  client: PoolClient,
  outletId: string,
  itemId: string,
  batchId: string | null,
  qtyTh: number,
): Promise<void> {
  if (qtyTh <= 0) return;
  let target = batchId;
  if (!target) {
    const res = await client.query<{ id: string }>(
      `SELECT id FROM stock_batches
       WHERE outlet_id = $1 AND inventory_item_id = $2
       ORDER BY expiry_date DESC NULLS LAST, created_at DESC
       LIMIT 1`,
      [outletId, itemId],
    );
    target = res.rows[0]?.id ?? null;
  }
  if (target) {
    await client.query(
      'UPDATE stock_batches SET remaining_qty_th = LEAST(received_qty_th, remaining_qty_th + $2) WHERE id = $1',
      [target, Math.trunc(qtyTh)],
    );
  }
}

export async function autoRestoreDishesForItemTx(
  client: PoolClient,
  outletId: string,
  inventoryItemId: string,
  newStockTh: number,
): Promise<number> {
  if (newStockTh <= 0) return 0;
  const flagRes = await client.query<{ auto_disabled_by_stock: boolean }>(
    'SELECT auto_disabled_by_stock FROM inventory_items WHERE id = $1 AND outlet_id = $2',
    [inventoryItemId, outletId],
  );
  if (!flagRes.rows[0]?.auto_disabled_by_stock) return 0;

  const upd = await client.query(
    `UPDATE menu_items
     SET is_available = TRUE, auto_turn_on_at = NULL, version = version + 1
     WHERE outlet_id = $1 AND direct_inventory_item_id = $2 AND is_available = FALSE`,
    [outletId, inventoryItemId],
  );
  await client.query(
    'UPDATE inventory_items SET auto_disabled_by_stock = FALSE WHERE id = $1',
    [inventoryItemId],
  );
  if ((upd.rowCount ?? 0) > 0) {
    await client.query(
      'UPDATE outlet_sync_cursors SET catalog_version = catalog_version + 1 WHERE outlet_id = $1',
      [outletId],
    );
  }
  return upd.rowCount ?? 0;
}
