import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatINR } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export const metadata = { title: 'Sales Summary' };

export default async function ReportsSalesPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.reports.view');

  const summary = await withTenantTx(ctx.tenantId, async (client) => {
    const res = await client.query<{ bills: string; revenue: string; tax: string; discount: string }>(
      `SELECT COUNT(*)::text AS bills,
              COALESCE(SUM(grand_total_minor), 0)::text AS revenue,
              COALESCE(SUM(tax_minor), 0)::text AS tax,
              COALESCE(SUM(discount_minor), 0)::text AS discount
       FROM invoices WHERE outlet_id = $1 AND status <> 'CANCELLED' AND invoice_type <> 'CREDIT_NOTE'`,
      [outlet.outletId],
    );
    return res.rows[0] ?? { bills: '0', revenue: '0', tax: '0', discount: '0' };
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Sales Summary" description="All-time billed revenue, taxes, and discounts for this outlet." />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card><CardHeader className="pb-2"><CardDescription>All-time Revenue</CardDescription><CardTitle className="text-2xl tabular-nums">{formatINR(Number(summary.revenue))}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Bills Issued</CardDescription><CardTitle className="text-2xl tabular-nums">{summary.bills}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Total Tax</CardDescription><CardTitle className="text-2xl tabular-nums">{formatINR(Number(summary.tax))}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Discounts Given</CardDescription><CardTitle className="text-2xl tabular-nums">{formatINR(Number(summary.discount))}</CardTitle></CardHeader></Card>
      </div>
    </div>
  );
}
