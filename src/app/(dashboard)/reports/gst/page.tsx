import { and, desc, eq, gte, lte } from 'drizzle-orm';
import { invoices } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import type { GstInvoiceInput } from '@/lib/gst-report-helpers';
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

function parseIstStartUtc(ymd: string): Date {
  return new Date(`${ymd}T00:00:00+05:30`);
}

function parseIstEndUtc(ymd: string): Date {
  return new Date(`${ymd}T23:59:59.999+05:30`);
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

  const rows = await withTenantTx(ctx.tenantId, (tx) =>
    tx
      .select({
        id: invoices.id,
        invoiceNumber: invoices.invoiceNumber,
        invoiceType: invoices.invoiceType,
        status: invoices.status,
        supplyType: invoices.supplyType,
        buyerGstin: invoices.buyerGstin,
        subtotalMinor: invoices.subtotalMinor,
        discountMinor: invoices.discountMinor,
        chargesMinor: invoices.chargesMinor,
        taxMinor: invoices.taxMinor,
        roundOffMinor: invoices.roundOffMinor,
        grandTotalMinor: invoices.grandTotalMinor,
        originalInvoiceId: invoices.originalInvoiceId,
        taxBreakdown: invoices.taxBreakdown,
        lineItems: invoices.lineItems,
        createdAt: invoices.createdAt,
      })
      .from(invoices)
      .where(
        and(
          eq(invoices.outletId, outlet.outletId),
          gte(invoices.createdAt, parseIstStartUtc(from)),
          lte(invoices.createdAt, parseIstEndUtc(to)),
        ),
      )
      .orderBy(desc(invoices.createdAt))
      .limit(5000),
  );

  const data: GstInvoiceInput[] = rows.map((r) => ({
    ...r,
    createdAt: r.createdAt.toISOString(),
    taxBreakdown: Array.isArray(r.taxBreakdown) ? (r.taxBreakdown as GstInvoiceInput['taxBreakdown']) : [],
    lineItems: Array.isArray(r.lineItems) ? (r.lineItems as GstInvoiceInput['lineItems']) : [],
  }));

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
        isTruncated={rows.length >= 5000}
      />
    </div>
  );
}
