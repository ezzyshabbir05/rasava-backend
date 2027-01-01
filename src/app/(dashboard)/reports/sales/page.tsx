import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { loadReportsHubData } from '@/lib/analytics-queries';
import { RevenueReportClient } from '@/components/analytics/revenue-report-client';

export const metadata = { title: 'Sales Summary' };

export default async function ReportsSalesPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.reports.view',
  );

  const hubData = await loadReportsHubData(ctx.tenantId, outlet.outletId);

  return (
    <RevenueReportClient
      monthlyChannels={hubData.monthlyChannels}
      peakHours={hubData.peakHours}
      topDishes={hubData.topDishes}
      categoryRevenue={hubData.categoryRevenue}
      generatedAtIso={hubData.generatedAtIso}
      outletName={outlet.tradeName}
    />
  );
}
