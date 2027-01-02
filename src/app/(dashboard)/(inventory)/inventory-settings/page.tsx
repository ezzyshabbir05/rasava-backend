import { and, asc, eq, ne } from 'drizzle-orm';
import { outlets } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { loadFullInventorySettingsTx } from '@/lib/inventory-engine';
import { PageHeader } from '@/components/shell/page-header';
import { InventorySettingsClient } from './inventory-settings-client';

export const metadata = { title: 'Inventory Settings' };

export default async function InventorySettingsPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.settings.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const settings = await loadFullInventorySettingsTx(tx, outlet.outletId);
    const otherOutlets = await tx
      .select({ id: outlets.id, tradeName: outlets.tradeName, ownershipType: outlets.ownershipType })
      .from(outlets)
      .where(and(eq(outlets.tenantId, ctx.tenantId), eq(outlets.isActive, true), ne(outlets.id, outlet.outletId)))
      .orderBy(asc(outlets.tradeName));
    return { settings, otherOutlets };
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Inventory Settings"
        description="Configure all 36 tracking, costing, purchasing, indent/transfer, wastage, audit, expiry, and document numbering controls."
      />
      <InventorySettingsClient initial={data.settings} otherOutlets={data.otherOutlets} />
    </div>
  );
}
