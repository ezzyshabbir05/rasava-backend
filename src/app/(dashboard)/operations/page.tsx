import { eq } from 'drizzle-orm';
import { outletSettings } from '@/db/schema';
import { withTenantTx } from '@/db/rls';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { getModuleVisibility, resolveOperationalConfig } from '@/lib/outlet-capabilities';
import { loadOperationsHubData } from '@/lib/hub-queries';
import { OperationsHubClient } from '@/components/hubs/operations-hub-client';

export const metadata = { title: 'Operations' };

export default async function OperationsHubPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.operations.view',
  );

  const visRow = await withTenantTx(ctx.tenantId, async (tx) => {
    const [row] = await tx
      .select({
        inventoryMode: outletSettings.inventoryMode,
        operationalConfig: outletSettings.operationalConfig,
      })
      .from(outletSettings)
      .where(eq(outletSettings.outletId, outlet.outletId))
      .limit(1);
    return row ?? null;
  });

  const opConfig = resolveOperationalConfig(outlet.outletType, visRow?.operationalConfig);
  const visibility = getModuleVisibility(opConfig, visRow?.inventoryMode ?? 'DISABLED');

  const data = await loadOperationsHubData(ctx.tenantId, outlet.outletId);

  return (
    <OperationsHubClient
      data={data}
      outletName={outlet.tradeName}
      showKots={visibility.kots}
    />
  );
}
