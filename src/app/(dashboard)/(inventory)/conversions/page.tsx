import { and, asc, desc, eq } from 'drizzle-orm';
import { inventoryItems, inventoryItemUnits, stockConversionLines, stockConversions } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { PageHeader } from '@/components/shell/page-header';
import { ConversionsClient } from './conversions-client';

export const metadata = { title: 'Stock Conversions' };

export default async function ConversionsPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.inventory.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const items = await tx
      .select({ id: inventoryItems.id, name: inventoryItems.name, baseUnitCode: inventoryItems.baseUnitCode })
      .from(inventoryItems)
      .where(and(eq(inventoryItems.outletId, outlet.outletId), eq(inventoryItems.isActive, true)))
      .orderBy(asc(inventoryItems.name));
    const units = await tx
      .select({ inventoryItemId: inventoryItemUnits.inventoryItemId, unitCode: inventoryItemUnits.unitCode })
      .from(inventoryItemUnits)
      .where(eq(inventoryItemUnits.outletId, outlet.outletId));
    const rows = await tx
      .select()
      .from(stockConversions)
      .where(eq(stockConversions.outletId, outlet.outletId))
      .orderBy(desc(stockConversions.createdAt))
      .limit(100);
    const lines = await tx
      .select()
      .from(stockConversionLines)
      .where(eq(stockConversionLines.outletId, outlet.outletId));
    return { items, units, rows, lines };
  });

  const itemMap = new Map(data.items.map((i) => [i.id, i.name]));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Conversions"
        description="Repack bulk stock into consumption units or convert whole raw materials into trimmed/prepped yield with automatic cost reallocation."
      />
      <ConversionsClient
        outletId={outlet.outletId}
        items={data.items.map((i) => ({
          id: i.id,
          name: i.name,
          baseUnitCode: i.baseUnitCode,
          units: [i.baseUnitCode, ...data.units.filter((u) => u.inventoryItemId === i.id).map((u) => u.unitCode)],
        }))}
        conversions={data.rows.map((r) => ({
          id: r.id,
          conversionNumber: r.conversionNumber,
          conversionType: r.conversionType,
          totalInputCostMinor: Number(r.totalInputCostMinor),
          yieldLossBps: Number(r.yieldLossBps),
          notes: r.notes,
          createdBy: r.createdBy,
          createdAt: r.createdAt.toISOString(),
          inputs: data.lines.filter((l) => l.conversionId === r.id && l.direction === 'INPUT').map((l) => `${itemMap.get(l.inventoryItemId) ?? 'Item'} (${Number(l.inputQtyTh) / 1000} ${l.unitCode})`),
          outputs: data.lines.filter((l) => l.conversionId === r.id && l.direction === 'OUTPUT').map((l) => `${itemMap.get(l.inventoryItemId) ?? 'Item'} (${Number(l.inputQtyTh) / 1000} ${l.unitCode})`),
        }))}
      />
    </div>
  );
}
