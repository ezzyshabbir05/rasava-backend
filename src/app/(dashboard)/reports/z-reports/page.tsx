import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { loadReportsHubData } from '@/lib/analytics-queries';
import { ZReportsClient } from '@/components/analytics/z-reports-client';

export const metadata = { title: 'Day-End (Z) Reports' };

export default async function ReportsZPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.reports.view',
  );

  const hubData = await loadReportsHubData(ctx.tenantId, outlet.outletId);

  return (
    <ZReportsClient
      zReports={hubData.zReports}
      generatedAtIso={hubData.generatedAtIso}
      outletName={outlet.tradeName}
    />
  );
}
