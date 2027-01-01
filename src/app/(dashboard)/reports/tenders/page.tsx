import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { loadReportsHubData } from '@/lib/analytics-queries';
import { TendersReportClient } from '@/components/analytics/tenders-report-client';

export const metadata = { title: 'Tender Breakdown' };

export default async function ReportsTendersPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.reports.view',
  );

  const hubData = await loadReportsHubData(ctx.tenantId, outlet.outletId);

  return (
    <TendersReportClient
      monthlyTenders={hubData.monthlyTenders}
      generatedAtIso={hubData.generatedAtIso}
      outletName={outlet.tradeName}
    />
  );
}
