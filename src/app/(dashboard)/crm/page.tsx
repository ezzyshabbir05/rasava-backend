import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { loadCrmHubData } from '@/lib/hub-queries';
import { CrmHubClient } from '@/components/hubs/crm-hub-client';

export const metadata = { title: 'Guests & Khata' };

export default async function CrmHubPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.crm.manage',
  );

  const data = await loadCrmHubData(ctx.tenantId, outlet.outletId);

  return <CrmHubClient data={data} outletName={outlet.tradeName} />;
}
