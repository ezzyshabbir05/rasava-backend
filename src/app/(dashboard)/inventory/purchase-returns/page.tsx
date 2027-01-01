import { and, asc, desc, eq } from 'drizzle-orm';
import { inventoryItems, purchaseReturns, suppliers } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { PageHeader } from '@/components/shell/page-header';
import { PurchaseReturnsClient } from './purchase-returns-client';

export const metadata = { title: 'Purchase Returns' };

export default async function PurchaseReturnsPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.procurement.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const returns = await tx.select().from(purchaseReturns).where(eq(purchaseReturns.outletId, outlet.outletId)).orderBy(desc(purchaseReturns.createdAt)).limit(100);
    const vendors = await tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(and(eq(suppliers.tenantId, ctx.tenantId), eq(suppliers.isActive, true))).orderBy(asc(suppliers.name));
    const items = await tx.select({ id: inventoryItems.id, name: inventoryItems.name, baseUnitCode: inventoryItems.baseUnitCode, gstRateBps: inventoryItems.gstRateBps }).from(inventoryItems).where(and(eq(inventoryItems.outletId, outlet.outletId), eq(inventoryItems.isActive, true))).orderBy(asc(inventoryItems.name));
    return { returns, vendors, items };
  });

  const vendorMap = new Map(data.vendors.map((v) => [v.id, v.name]));

  return (
    <div className="space-y-6">
      <PageHeader title="Purchase Returns" description="Issue debit notes to suppliers for damaged, expired, or short-delivered stock with automatic GST & stock reversal." />
      <PurchaseReturnsClient
        outletId={outlet.outletId}
        vendors={data.vendors}
        items={data.items.map((i) => ({ id: i.id, name: i.name, baseUnitCode: i.baseUnitCode, gstPct: Number(i.gstRateBps) / 100 }))}
        returns={data.returns.map((r) => ({
          id: r.id,
          returnNumber: r.returnNumber,
          supplierName: vendorMap.get(r.supplierId) ?? 'Vendor',
          reason: r.reason,
          totalMinor: Number(r.totalMinor),
          status: r.status,
          createdAt: r.createdAt.toISOString(),
        }))}
      />
    </div>
  );
}
