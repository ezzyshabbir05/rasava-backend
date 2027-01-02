import { and, asc, desc, eq, ne } from 'drizzle-orm';
import { inventoryIndentItems, inventoryIndents, inventoryItems, outlets, suppliers } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { PageHeader } from '@/components/shell/page-header';
import { IndentsClient } from './indents-client';

export const metadata = { title: 'Indents / Requests' };

export default async function IndentsPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.inventory.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const indents = await tx.select().from(inventoryIndents).where(eq(inventoryIndents.outletId, outlet.outletId)).orderBy(desc(inventoryIndents.createdAt)).limit(100);
    const indItems = await tx.select().from(inventoryIndentItems).where(eq(inventoryIndentItems.outletId, outlet.outletId));
    const items = await tx.select({ id: inventoryItems.id, name: inventoryItems.name, baseUnitCode: inventoryItems.baseUnitCode }).from(inventoryItems).where(and(eq(inventoryItems.outletId, outlet.outletId), eq(inventoryItems.isActive, true))).orderBy(asc(inventoryItems.name));
    const vendors = await tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(and(eq(suppliers.tenantId, ctx.tenantId), eq(suppliers.isActive, true))).orderBy(asc(suppliers.name));
    const otherOutlets = await tx.select({ id: outlets.id, tradeName: outlets.tradeName }).from(outlets).where(and(eq(outlets.tenantId, ctx.tenantId), ne(outlets.id, outlet.outletId), eq(outlets.isActive, true)));
    return { indents, indItems, items, vendors, otherOutlets };
  });

  const itemMap = new Map(data.items.map((i) => [i.id, i.name]));

  return (
    <div className="space-y-6">
      <PageHeader title="Indents / Requests" description="Raise stock requisitions for vendor purchasing or central kitchen transfers and convert approved indents directly to POs." />
      <IndentsClient
        outletId={outlet.outletId}
        items={data.items}
        vendors={data.vendors}
        otherOutlets={data.otherOutlets}
        indents={data.indents.map((ind) => ({
          id: ind.id,
          indentNumber: ind.indentNumber,
          requestType: ind.requestType,
          status: ind.status,
          neededByDate: ind.neededByDate,
          requestedBy: ind.requestedBy,
          createdAt: ind.createdAt.toISOString(),
          lines: data.indItems.filter((l) => l.indentId === ind.id).map((l) => `${itemMap.get(l.inventoryItemId) ?? 'Item'} (${Number(l.inputQtyTh) / 1000} ${l.unitCode})`),
        }))}
      />
    </div>
  );
}
