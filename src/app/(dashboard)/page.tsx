import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { loadOverviewAnalytics } from '@/lib/analytics-queries';
import { OverviewClient } from '@/components/analytics/overview-client';

export const metadata = { title: 'Dashboard' };

export default async function DashboardOverviewPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.overview.view',
  );

  const data = await loadOverviewAnalytics(ctx.tenantId, outlet.outletId);

  return <OverviewClient data={data} outletName={outlet.tradeName} />;
}
