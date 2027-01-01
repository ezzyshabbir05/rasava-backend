import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { loadGstInvoicesForRange, loadReportsHubData } from '@/lib/analytics-queries';
import {
  ReportsHubClient,
  type ReportsHubTab,
} from '@/components/analytics/reports-hub-client';

export const metadata = { title: 'Reports & Analytics' };

function defaultMonthRangeIST(): { from: string; to: string } {
  const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const y = istNow.getUTCFullYear();
  const m = String(istNow.getUTCMonth() + 1).padStart(2, '0');
  const d = String(istNow.getUTCDate()).padStart(2, '0');
  return { from: `${y}-${m}-01`, to: `${y}-${m}-${d}` };
}

function isValidCalendarYmd(ymd: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return false;
  const d = new Date(`${ymd}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === ymd;
}

const VALID_TABS = new Set<ReportsHubTab>(['revenue', 'tenders', 'z-reports', 'gst']);

export default async function ReportsHubPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; from?: string; to?: string }>;
}) {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.reports.view',
  );
  const params = await searchParams;
  const activeTab: ReportsHubTab =
    params.tab && VALID_TABS.has(params.tab as ReportsHubTab)
      ? (params.tab as ReportsHubTab)
      : 'revenue';

  const fallback = defaultMonthRangeIST();
  const from = params.from && isValidCalendarYmd(params.from) ? params.from : fallback.from;
  const to = params.to && isValidCalendarYmd(params.to) ? params.to : fallback.to;

  const [hubData, gstData] = await Promise.all([
    loadReportsHubData(ctx.tenantId, outlet.outletId),
    loadGstInvoicesForRange(ctx.tenantId, outlet.outletId, from, to),
  ]);

  return (
    <ReportsHubClient
      activeTab={activeTab}
      hubData={hubData}
      outletId={outlet.outletId}
      outletName={outlet.tradeName}
      gstFrom={from}
      gstTo={to}
      gstRows={gstData.rows}
      gstTruncated={gstData.isTruncated}
    />
  );
}
