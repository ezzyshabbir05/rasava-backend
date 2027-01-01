import { eq } from 'drizzle-orm';
import { outletSettings } from '@/db/schema';
import { withTenantTx } from '@/db/rls';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { loadInventoryHubData } from '@/lib/hub-queries';
import { InventoryHubClient } from '@/components/hubs/inventory-hub-client';

export const metadata = { title: 'Inventory' };

export default async function InventoryHubPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.inventory.manage',
  );

  const settingsRow = await withTenantTx(ctx.tenantId, async (tx) => {
    const [row] = await tx
      .select({ inventoryMode: outletSettings.inventoryMode })
      .from(outletSettings)
      .where(eq(outletSettings.outletId, outlet.outletId))
      .limit(1);
    return row ?? null;
  });

  const inventoryTracked = (settingsRow?.inventoryMode ?? 'DISABLED') === 'TRACKED';
  const data = await loadInventoryHubData(ctx.tenantId, outlet.outletId, inventoryTracked);

  return <InventoryHubClient data={data} outletName={outlet.tradeName} />;
}
