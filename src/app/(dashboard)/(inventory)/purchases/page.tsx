import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { goodsReceiptNotes, inventoryItems, purchaseOrderItems, purchaseOrders, suppliers } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { PageHeader } from '@/components/shell/page-header';
import { PurchasesClient } from './purchases-client';

export const metadata = { title: 'Purchases / GRN' };

export default async function PurchasesPage({ searchParams }: { searchParams: Promise<{ po?: string }> }) {
  const sp = await searchParams;
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.procurement.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const grns = await tx.select().from(goodsReceiptNotes).where(eq(goodsReceiptNotes.outletId, outlet.outletId)).orderBy(desc(goodsReceiptNotes.receivedAt)).limit(100);
    const vendors = await tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(and(eq(suppliers.tenantId, ctx.tenantId), eq(suppliers.isActive, true))).orderBy(asc(suppliers.name));
    const items = await tx.select({ id: inventoryItems.id, name: inventoryItems.name, baseUnitCode: inventoryItems.baseUnitCode, gstRateBps: inventoryItems.gstRateBps }).from(inventoryItems).where(and(eq(inventoryItems.outletId, outlet.outletId), eq(inventoryItems.isActive, true))).orderBy(asc(inventoryItems.name));
    const openPos = await tx.select({ id: purchaseOrders.id, poNumber: purchaseOrders.poNumber, supplierId: purchaseOrders.supplierId }).from(purchaseOrders).where(and(eq(purchaseOrders.outletId, outlet.outletId), inArray(purchaseOrders.status, ['APPROVED', 'SENT', 'PARTIAL'])));
    const poLines = openPos.length ? await tx.select().from(purchaseOrderItems).where(inArray(purchaseOrderItems.poId, openPos.map((p) => p.id))) : [];
    return { grns, vendors, items, openPos, poLines };
  });

  const vendorMap = new Map(data.vendors.map((v) => [v.id, v.name]));

  return (
    <div className="space-y-6">
      <PageHeader title="Purchases / GRN" description="Receive goods against an approved PO or post a direct cash/credit purchase with GST, batch/expiry, and landed freight." />
      <PurchasesClient
        outletId={outlet.outletId}
        initialPoId={sp.po ?? null}
        vendors={data.vendors}
        items={data.items.map((i) => ({ id: i.id, name: i.name, baseUnitCode: i.baseUnitCode, gstPct: Number(i.gstRateBps) / 100 }))}
        openPos={data.openPos.map((p) => ({
          id: p.id,
          poNumber: p.poNumber,
          supplierId: p.supplierId,
          lines: data.poLines.filter((l) => l.poId === p.id).map((l) => ({
            poItemId: l.id,
            inventoryItemId: l.inventoryItemId,
            unitCode: l.unitCode,
            remainingQty: Math.max(0, (Number(l.baseQtyTh) - Number(l.receivedBaseTh)) / 1000),
            unitCostRupees: Number(l.unitCostMinor) / 100,
            taxPct: Number(l.taxRateBps) / 100,
          })),
        }))}
        grns={data.grns.map((g) => ({
          id: g.id,
          grnNumber: g.grnNumber,
          supplierName: g.supplierId ? vendorMap.get(g.supplierId) ?? 'Vendor' : 'Cash / Direct',
          invoiceRef: g.invoiceRef,
          isDirectPurchase: g.isDirectPurchase,
          paymentStatus: g.paymentStatus,
          totalMinor: Number(g.totalMinor),
          paidMinor: Number(g.paidMinor),
          receivedAt: g.receivedAt.toISOString(),
        }))}
      />
    </div>
  );
}
