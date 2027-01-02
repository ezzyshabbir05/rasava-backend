import { and, asc, desc, eq } from 'drizzle-orm';
import { inventoryItems, purchaseOrders, suppliers } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { PageHeader } from '@/components/shell/page-header';
import { PurchaseOrdersClient } from './purchase-orders-client';

export const metadata = { title: 'Purchase Orders' };

export default async function PurchaseOrdersPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.procurement.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const pos = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.outletId, outlet.outletId)).orderBy(desc(purchaseOrders.createdAt)).limit(100);
    const vendors = await tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(and(eq(suppliers.tenantId, ctx.tenantId), eq(suppliers.isActive, true))).orderBy(asc(suppliers.name));
    const items = await tx.select({ id: inventoryItems.id, name: inventoryItems.name, baseUnitCode: inventoryItems.baseUnitCode, gstRateBps: inventoryItems.gstRateBps }).from(inventoryItems).where(and(eq(inventoryItems.outletId, outlet.outletId), eq(inventoryItems.isActive, true))).orderBy(asc(inventoryItems.name));
    return { pos, vendors, items };
  });

  const vendorMap = new Map(data.vendors.map((v) => [v.id, v.name]));

  return (
    <div className="space-y-6">
      <PageHeader title="Purchase Orders" description="Create, approve, send, and print vendor Purchase Orders." />
      <PurchaseOrdersClient
        outletId={outlet.outletId}
        vendors={data.vendors}
        items={data.items.map((i) => ({ id: i.id, name: i.name, baseUnitCode: i.baseUnitCode, gstPct: Number(i.gstRateBps) / 100 }))}
        orders={data.pos.map((p) => ({
          id: p.id,
          poNumber: p.poNumber,
          supplierName: vendorMap.get(p.supplierId) ?? 'Supplier',
          status: p.status,
          expectedDate: p.expectedDate,
          totalMinor: Number(p.totalMinor),
          createdByName: p.createdByName,
          createdAt: p.createdAt.toISOString(),
        }))}
      />
    </div>
  );
}
