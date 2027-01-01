import { and, eq, ne, sql } from 'drizzle-orm';
import { invoices } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatINR } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export const metadata = { title: 'Sales Summary' };

export default async function ReportsSalesPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.reports.view');

  const summary = await withTenantTx(ctx.tenantId, async (tx) => {
    const [row] = await tx
      .select({
        bills: sql<number>`COUNT(*) FILTER (WHERE ${invoices.invoiceType} <> 'CREDIT_NOTE')::int`,
        revenue: sql<string>`COALESCE(SUM(CASE WHEN ${invoices.invoiceType} = 'CREDIT_NOTE' THEN -${invoices.grandTotalMinor} ELSE ${invoices.grandTotalMinor} END), 0)`,
        tax: sql<string>`COALESCE(SUM(CASE WHEN ${invoices.invoiceType} = 'CREDIT_NOTE' THEN -${invoices.taxMinor} ELSE ${invoices.taxMinor} END), 0)`,
        discount: sql<string>`COALESCE(SUM(CASE WHEN ${invoices.invoiceType} = 'CREDIT_NOTE' THEN -${invoices.discountMinor} ELSE ${invoices.discountMinor} END), 0)`,
      })
      .from(invoices)
      .where(
        and(
          eq(invoices.outletId, outlet.outletId),
          ne(invoices.status, 'CANCELLED'),
        ),
      );
    return row ?? { bills: 0, revenue: '0', tax: '0', discount: '0' };
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Sales Summary" description="All-time billed revenue, taxes, and discounts for this outlet." />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card><CardHeader><CardDescription>All-time Revenue</CardDescription><CardTitle className="text-2xl tabular-nums">{formatINR(Number(summary.revenue))}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Bills Issued</CardDescription><CardTitle className="text-2xl tabular-nums">{summary.bills}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Total Tax</CardDescription><CardTitle className="text-2xl tabular-nums">{formatINR(Number(summary.tax))}</CardTitle></CardHeader></Card>
        <Card><CardHeader><CardDescription>Discounts Given</CardDescription><CardTitle className="text-2xl tabular-nums">{formatINR(Number(summary.discount))}</CardTitle></CardHeader></Card>
      </div>
    </div>
  );
}
