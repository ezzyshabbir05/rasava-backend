import { and, asc, desc, eq } from 'drizzle-orm';
import { inventoryItems, rawMaterialSaleReturns, rawMaterialSales, suppliers } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { loadFullInventorySettingsTx } from '@/lib/inventory-engine';
import { PageHeader } from '@/components/shell/page-header';
import { SalesClient } from './sales-client';

export const metadata = { title: 'Raw Material Sales' };

export default async function RawMaterialSalesPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.inventory.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const settings = await loadFullInventorySettingsTx(tx, outlet.outletId);
    const sales = await tx.select().from(rawMaterialSales).where(eq(rawMaterialSales.outletId, outlet.outletId)).orderBy(desc(rawMaterialSales.createdAt)).limit(100);
    const returns = await tx.select().from(rawMaterialSaleReturns).where(eq(rawMaterialSaleReturns.outletId, outlet.outletId)).orderBy(desc(rawMaterialSaleReturns.createdAt)).limit(100);
    const items = await tx.select({ id: inventoryItems.id, name: inventoryItems.name, baseUnitCode: inventoryItems.baseUnitCode, gstRateBps: inventoryItems.gstRateBps }).from(inventoryItems).where(and(eq(inventoryItems.outletId, outlet.outletId), eq(inventoryItems.isActive, true))).orderBy(asc(inventoryItems.name));
    const buyers = await tx.select({ id: suppliers.id, name: suppliers.name, gstin: suppliers.gstin }).from(suppliers).where(and(eq(suppliers.tenantId, ctx.tenantId), eq(suppliers.isActive, true))).orderBy(asc(suppliers.name));
    return { settings, sales, returns, items, buyers };
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Raw Material Sales & Returns" description="Invoice raw stock to franchisees or B2B buyers using sequential RMS/{FY} GST series and manage sales returns." />
      <SalesClient
        outletId={outlet.outletId}
        enabled={data.settings.config.allowRawMaterialSales}
        items={data.items.map((i) => ({ id: i.id, name: i.name, baseUnitCode: i.baseUnitCode, gstPct: Number(i.gstRateBps) / 100 }))}
        buyers={data.buyers.map((b) => ({ id: b.id, name: b.name, gstin: b.gstin ?? '' }))}
        sales={data.sales.map((s) => ({
          id: s.id,
          invoiceNumber: s.invoiceNumber,
          buyerName: s.buyerName,
          totalMinor: Number(s.totalMinor),
          paymentStatus: s.paymentStatus,
          createdAt: s.createdAt.toISOString(),
        }))}
        returns={data.returns.map((r) => ({
          id: r.id,
          returnNumber: r.returnNumber,
          restockMode: r.restockMode,
          reason: r.reason,
          totalMinor: Number(r.totalMinor),
          createdAt: r.createdAt.toISOString(),
        }))}
      />
    </div>
  );
}
