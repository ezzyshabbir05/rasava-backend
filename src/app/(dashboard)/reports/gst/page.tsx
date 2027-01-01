import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { loadGstInvoicesForRange } from '@/lib/analytics-queries';
import { PageHeader } from '@/components/shell/page-header';
import { GstReportsClient } from './gst-client';

export const metadata = { title: 'GST / GSTR-1 Reports' };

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

export default async function ReportsGstPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.reports.view',
  );
  const params = await searchParams;
  const fallback = defaultMonthRangeIST();
  const from = params.from && isValidCalendarYmd(params.from) ? params.from : fallback.from;
  const to = params.to && isValidCalendarYmd(params.to) ? params.to : fallback.to;

  const { rows: data, isTruncated } = await loadGstInvoicesForRange(
    ctx.tenantId,
    outlet.outletId,
    from,
    to,
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="GST / GSTR-1 Reports"
        description="Table 13 document series, B2B/B2C & Credit Note summaries, and HSN/SAC totals for filing."
      />
      <GstReportsClient
        key={`${outlet.outletId}:${from}:${to}`}
        from={from}
        to={to}
        rows={data}
        isTruncated={isTruncated}
      />
    </div>
  );
}
