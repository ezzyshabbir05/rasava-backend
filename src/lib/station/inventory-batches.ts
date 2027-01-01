import { and, asc, desc, eq, gt, ne, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.ts';
import {
  inventoryItems,
  menuItems,
  outletSyncCursors,
  stockBatches,
} from '../../db/schema/index.ts';

export async function consumeFefoBatchesTx(
  tx: DbOrTx,
  outletId: string,
  itemId: string,
  baseQtyTh: number,
  preferredBatchId: string | null,
): Promise<Array<[string, number]>> {
  let remaining = Math.max(0, Math.trunc(baseQtyTh));
  const consumed: Array<[string, number]> = [];
  if (remaining === 0) return consumed;

  if (preferredBatchId) {
    const [row] = await tx
      .select({ remainingQtyTh: stockBatches.remainingQtyTh })
      .from(stockBatches)
      .where(
        and(
          eq(stockBatches.id, preferredBatchId),
          eq(stockBatches.outletId, outletId),
          eq(stockBatches.inventoryItemId, itemId),
          gt(stockBatches.remainingQtyTh, 0),
        ),
      )
      .for('update');
    const avail = Number(row?.remainingQtyTh ?? 0);
    const take = Math.min(avail, remaining);
    if (take > 0) {
      await tx
        .update(stockBatches)
        .set({ remainingQtyTh: sql`${stockBatches.remainingQtyTh} - ${take}` })
        .where(eq(stockBatches.id, preferredBatchId));
      consumed.push([preferredBatchId, take]);
      remaining -= take;
    }
  }

  if (remaining === 0) return consumed;

  const batches = await tx
    .select({ id: stockBatches.id, remainingQtyTh: stockBatches.remainingQtyTh })
    .from(stockBatches)
    .where(
      and(
        eq(stockBatches.outletId, outletId),
        eq(stockBatches.inventoryItemId, itemId),
        gt(stockBatches.remainingQtyTh, 0),
        preferredBatchId ? ne(stockBatches.id, preferredBatchId) : undefined,
      ),
    )
    .orderBy(sql`${stockBatches.expiryDate} ASC NULLS LAST`, asc(stockBatches.createdAt))
    .for('update');

  for (const row of batches) {
    if (remaining <= 0) break;
    const avail = Number(row.remainingQtyTh);
    const take = Math.min(avail, remaining);
    if (take <= 0) continue;
    await tx
      .update(stockBatches)
      .set({ remainingQtyTh: sql`${stockBatches.remainingQtyTh} - ${take}` })
      .where(eq(stockBatches.id, row.id));
    consumed.push([row.id, take]);
    remaining -= take;
  }

  return consumed;
}

export async function restoreBatchQtyTx(
  tx: DbOrTx,
  outletId: string,
  itemId: string,
  batchId: string | null,
  qtyTh: number,
): Promise<void> {
  let remaining = Math.trunc(qtyTh);
  if (remaining <= 0) return;

  const updateOne = async (targetId: string) => {
    const [b] = await tx
      .select({
        receivedQtyTh: stockBatches.receivedQtyTh,
        remainingQtyTh: stockBatches.remainingQtyTh,
      })
      .from(stockBatches)
      .where(and(eq(stockBatches.id, targetId), eq(stockBatches.outletId, outletId)))
      .for('update')
      .limit(1);
    if (!b) return 0;
    const headroom = Math.max(0, Number(b.receivedQtyTh) - Number(b.remainingQtyTh));
    if (headroom <= 0) return 0;
    const restore = Math.min(remaining, headroom);
    await tx
      .update(stockBatches)
      .set({ remainingQtyTh: sql`${stockBatches.remainingQtyTh} + ${restore}` })
      .where(eq(stockBatches.id, targetId));
    return restore;
  };

  if (batchId) {
    remaining -= await updateOne(batchId);
    if (remaining <= 0) return;
  }

  const depleted = await tx
    .select({ id: stockBatches.id })
    .from(stockBatches)
    .where(
      and(
        eq(stockBatches.outletId, outletId),
        eq(stockBatches.inventoryItemId, itemId),
        sql`${stockBatches.remainingQtyTh} < ${stockBatches.receivedQtyTh}`,
      ),
    )
    .orderBy(sql`${stockBatches.expiryDate} DESC NULLS LAST`, desc(stockBatches.createdAt))
    .limit(20);

  for (const row of depleted) {
    if (remaining <= 0) break;
    if (batchId && row.id === batchId) continue;
    remaining -= await updateOne(row.id);
  }
}

export async function autoRestoreDishesForItemTx(
  tx: DbOrTx,
  outletId: string,
  inventoryItemId: string,
  newStockTh: number,
): Promise<number> {
  if (newStockTh <= 0) return 0;
  const [flag] = await tx
    .select({ autoDisabledByStock: inventoryItems.autoDisabledByStock })
    .from(inventoryItems)
    .where(and(eq(inventoryItems.id, inventoryItemId), eq(inventoryItems.outletId, outletId)))
    .limit(1);
  if (!flag?.autoDisabledByStock) return 0;

  const updated = await tx
    .update(menuItems)
    .set({
      isAvailable: true,
      autoTurnOnAt: null,
      version: sql`${menuItems.version} + 1`,
    })
    .where(
      and(
        eq(menuItems.outletId, outletId),
        eq(menuItems.directInventoryItemId, inventoryItemId),
        eq(menuItems.isAvailable, false),
      ),
    )
    .returning({ id: menuItems.id });

  await tx
    .update(inventoryItems)
    .set({ autoDisabledByStock: false })
    .where(eq(inventoryItems.id, inventoryItemId));

  if (updated.length > 0) {
    await tx
      .update(outletSyncCursors)
      .set({ catalogVersion: sql`${outletSyncCursors.catalogVersion} + 1` })
      .where(eq(outletSyncCursors.outletId, outletId));
    await tx.execute(
      sql`SELECT pg_notify('outlet_events', ${JSON.stringify({
        outlet_id: outletId,
        event_type: 'CATALOG_UPDATED',
        ts: Math.floor(Date.now() / 1000),
      })})`,
    );
  }
  return updated.length;
}
