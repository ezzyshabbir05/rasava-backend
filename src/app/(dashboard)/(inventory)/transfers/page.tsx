import { and, asc, desc, eq, ne, or } from 'drizzle-orm';
import { inventoryItems, outlets, stockTransfers } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { loadFullInventorySettingsTx } from '@/lib/inventory-engine';
import { PageHeader } from '@/components/shell/page-header';
import { TransfersClient } from './transfers-client';

export const metadata = { title: 'Internal Transfers' };

export default async function TransfersPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.inventory.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const settings = await loadFullInventorySettingsTx(tx, outlet.outletId);
    const items = await tx.select({ id: inventoryItems.id, name: inventoryItems.name, baseUnitCode: inventoryItems.baseUnitCode }).from(inventoryItems).where(and(eq(inventoryItems.outletId, outlet.outletId), eq(inventoryItems.isActive, true))).orderBy(asc(inventoryItems.name));
    const otherOutlets = await tx.select({ id: outlets.id, tradeName: outlets.tradeName }).from(outlets).where(and(eq(outlets.tenantId, ctx.tenantId), ne(outlets.id, outlet.outletId), eq(outlets.isActive, true)));
    const allOutlets = await tx.select({ id: outlets.id, tradeName: outlets.tradeName }).from(outlets).where(eq(outlets.tenantId, ctx.tenantId));
    const transfers = await tx.select().from(stockTransfers).where(or(eq(stockTransfers.outletId, outlet.outletId), eq(stockTransfers.toOutletId, outlet.outletId))).orderBy(desc(stockTransfers.createdAt)).limit(100);
    return { settings, items, otherOutlets, allOutlets, transfers };
  });

  const outletMap = new Map(data.allOutlets.map((o) => [o.id, o.tradeName]));

  return (
    <div className="space-y-6">
      <PageHeader title="Internal Transfers" description="Move stock between storage areas (intra-outlet) or dispatch/receive stock between Central Kitchen and branch outlets." />
      <TransfersClient
        outletId={outlet.outletId}
        storageAreas={data.settings.inventoryDefaultStorageAreas}
        items={data.items}
        otherOutlets={data.otherOutlets}
        transfers={data.transfers.map((t) => ({
          id: t.id,
          transferNumber: t.transferNumber,
          transferScope: t.transferScope,
          routeLabel:
            t.transferScope === 'INTRA_OUTLET'
              ? `${t.fromStorageArea ?? '?'} → ${t.toStorageArea ?? '?'}`
              : `${outletMap.get(t.outletId) ?? 'Outlet'} → ${t.toOutletId ? outletMap.get(t.toOutletId) ?? 'Branch' : '?'}`,
          status: t.status,
          totalMinor: Number(t.totalMinor),
          canReceive: t.status === 'IN_TRANSIT' && t.toOutletId === outlet.outletId,
          createdAt: t.createdAt.toISOString(),
        }))}
      />
    </div>
  );
}
