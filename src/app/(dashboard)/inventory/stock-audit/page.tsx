import { desc, eq, sql } from 'drizzle-orm';
import { inventoryItems, stockCountItems, stockCounts, stockLedger } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { loadFullInventorySettingsTx } from '@/lib/inventory-engine';
import { PageHeader } from '@/components/shell/page-header';
import { StockAuditClient } from './stock-audit-client';

export const metadata = { title: 'Closing & Stock Audit' };

export default async function StockAuditPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.inventory.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const settings = await loadFullInventorySettingsTx(tx, outlet.outletId);
    const counts = await tx.select().from(stockCounts).where(eq(stockCounts.outletId, outlet.outletId)).orderBy(desc(stockCounts.createdAt)).limit(60);
    const countLines = await tx.select().from(stockCountItems).where(eq(stockCountItems.outletId, outlet.outletId));
    const items = await tx.select({ id: inventoryItems.id, name: inventoryItems.name, baseUnitCode: inventoryItems.baseUnitCode, currentStockTh: inventoryItems.currentStockTh }).from(inventoryItems).where(eq(inventoryItems.outletId, outlet.outletId));
    const ledger = await tx.select().from(stockLedger).where(eq(stockLedger.outletId, outlet.outletId)).orderBy(desc(stockLedger.createdAt)).limit(150);

    const reconRes = await tx.execute<{ mismatches: string }>(sql`
      SELECT count(*)::text AS mismatches
      FROM inventory_items i
      LEFT JOIN (
        SELECT inventory_item_id, COALESCE(SUM(base_delta_th), 0) AS ledger_sum
        FROM stock_ledger
        WHERE outlet_id = ${outlet.outletId}::uuid
        GROUP BY inventory_item_id
      ) l ON l.inventory_item_id = i.id
      WHERE i.outlet_id = ${outlet.outletId}::uuid
        AND i.is_active = TRUE
        AND i.current_stock_th <> COALESCE(l.ledger_sum, 0)
    `);
    const mismatchCount = Number((reconRes as { rows?: Array<{ mismatches?: string }> }).rows?.[0]?.mismatches ?? 0);

    return { settings, counts, countLines, items, ledger, mismatchCount };
  });

  const itemMap = new Map(data.items.map((i) => [i.id, i]));

  return (
    <div className="space-y-6">
      <PageHeader title="Closing & Opening Stock / Physical Audit" description="Run blind closing counts, opening stock loads, cycle audits, view variance cost, and inspect the immutable stock ledger." />
      <StockAuditClient
        outletId={outlet.outletId}
        storageAreas={data.settings.inventoryDefaultStorageAreas}
        freezeBeforeDate={data.settings.config.freezeTransactionsBeforeDate}
        mismatchCount={data.mismatchCount}
        counts={data.counts.map((c) => ({
          id: c.id,
          countNumber: c.countNumber,
          countType: c.countType,
          countScope: c.countScope,
          storageArea: c.storageArea,
          isBlind: c.isBlind,
          status: c.status,
          varianceCostMinor: Number(c.varianceCostMinor),
          unexplainedVarianceMinor: Number(c.unexplainedVarianceMinor),
          createdAt: c.createdAt.toISOString(),
          lines: data.countLines.filter((l) => l.stockCountId === c.id).map((l) => ({
            id: l.id,
            itemName: itemMap.get(l.inventoryItemId)?.name ?? 'Item',
            unitCode: l.unitCode ?? itemMap.get(l.inventoryItemId)?.baseUnitCode ?? 'g',
            systemQtyTh: Number(l.systemQtyTh),
            countedQtyTh: Number(l.countedQtyTh),
            varianceQtyTh: Number(l.varianceQtyTh),
            varianceCostMinor: Number(l.varianceCostMinor),
          })),
        }))}
        ledger={data.ledger.map((l) => ({
          id: l.id,
          itemName: itemMap.get(l.inventoryItemId)?.name ?? 'Item',
          unitCode: itemMap.get(l.inventoryItemId)?.baseUnitCode ?? l.unitCode,
          movementType: l.movementType,
          baseDeltaTh: Number(l.baseDeltaTh),
          totalCostMinor: Number(l.totalCostMinor),
          notes: l.notes,
          actorName: l.actorName,
          createdAt: l.createdAt.toISOString(),
        }))}
      />
    </div>
  );
}
