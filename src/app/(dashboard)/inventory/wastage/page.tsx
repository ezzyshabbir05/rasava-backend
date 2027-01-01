import { and, asc, desc, eq } from 'drizzle-orm';
import { inventoryItems, wastageLogs } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { PageHeader } from '@/components/shell/page-header';
import { WastageClient } from './wastage-client';

export const metadata = { title: 'Wastage Entry' };

export default async function WastagePage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.inventory.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const items = await tx.select({ id: inventoryItems.id, name: inventoryItems.name, baseUnitCode: inventoryItems.baseUnitCode }).from(inventoryItems).where(and(eq(inventoryItems.outletId, outlet.outletId), eq(inventoryItems.isActive, true))).orderBy(asc(inventoryItems.name));
    const logs = await tx.select().from(wastageLogs).where(eq(wastageLogs.outletId, outlet.outletId)).orderBy(desc(wastageLogs.createdAt)).limit(120);
    return { items, logs };
  });

  const itemMap = new Map(data.items.map((i) => [i.id, i.name]));

  return (
    <div className="space-y-6">
      <PageHeader title="Wastage Entry" description="Log spoilage, expiry write-offs, damages, remakes, and staff meals with approval thresholds and cost tracking." />
      <WastageClient
        outletId={outlet.outletId}
        items={data.items}
        logs={data.logs.map((l) => ({
          id: l.id,
          itemName: l.inventoryItemId ? itemMap.get(l.inventoryItemId) ?? 'Item' : 'Menu Dish',
          qtyTh: Number(l.inputQtyTh),
          unitCode: l.unitCode,
          wastageType: l.wastageType,
          reason: l.reason,
          approvalStatus: l.approvalStatus,
          costMinor: Number(l.costMinor),
          actorName: l.actorName,
          createdAt: l.createdAt.toISOString(),
        }))}
      />
    </div>
  );
}
