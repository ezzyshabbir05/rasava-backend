import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatINR, formatISTDate } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

export const metadata = { title: 'Reports & GST' };

export default async function ReportsPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.reports.view',
  );

  const data = await withTenantTx(ctx.tenantId, async (client) => {
    const summary = await client.query<{
      bills: string;
      revenue: string;
      tax: string;
      discount: string;
    }>(
      `SELECT COUNT(*)::text AS bills,
              COALESCE(SUM(grand_total_minor), 0)::text AS revenue,
              COALESCE(SUM(tax_minor), 0)::text AS tax,
              COALESCE(SUM(discount_minor), 0)::text AS discount
       FROM invoices
       WHERE outlet_id = $1 AND status <> 'CANCELLED' AND invoice_type <> 'CREDIT_NOTE'`,
      [outlet.outletId],
    );
    const tenders = await client.query<{ tender_type: string; total: string; cnt: string }>(
      `SELECT tender_type, SUM(amount_minor)::text AS total, COUNT(*)::text AS cnt
       FROM payments WHERE outlet_id = $1 AND payment_type = 'PAYMENT'
       GROUP BY tender_type ORDER BY SUM(amount_minor) DESC`,
      [outlet.outletId],
    );
    const zReports = await client.query<{
      id: string;
      business_date: string;
      bill_count: number;
      grand_total_sum_minor: string;
      variance_minor: string;
      closed_by_name: string;
    }>(
      `SELECT id, business_date::text AS business_date, bill_count,
              grand_total_sum_minor::text AS grand_total_sum_minor,
              variance_minor::text AS variance_minor, closed_by_name
       FROM day_end_reports WHERE outlet_id = $1 ORDER BY business_date DESC LIMIT 30`,
      [outlet.outletId],
    );
    return {
      summary: summary.rows[0] ?? { bills: '0', revenue: '0', tax: '0', discount: '0' },
      tenders: tenders.rows,
      zReports: zReports.rows,
    };
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Reports & GST"
        description="Consolidated revenue, tender breakdown, and fiscal day-end (Z) reports."
      />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card><CardHeader className="pb-2"><CardDescription>All-time Revenue</CardDescription><CardTitle className="text-2xl tabular-nums">{formatINR(Number(data.summary.revenue))}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Bills Issued</CardDescription><CardTitle className="text-2xl tabular-nums">{data.summary.bills}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Total Tax</CardDescription><CardTitle className="text-2xl tabular-nums">{formatINR(Number(data.summary.tax))}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Discounts Given</CardDescription><CardTitle className="text-2xl tabular-nums">{formatINR(Number(data.summary.discount))}</CardTitle></CardHeader></Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="text-base">Tender Breakdown</CardTitle></CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader><TableRow><TableHead>Tender</TableHead><TableHead>Txns</TableHead><TableHead>Amount</TableHead></TableRow></TableHeader>
              <TableBody>
                {data.tenders.length === 0 ? (
                  <TableRow><TableCell colSpan={3} className="text-center text-muted-foreground">No payments recorded yet.</TableCell></TableRow>
                ) : data.tenders.map((t) => (
                  <TableRow key={t.tender_type}>
                    <TableCell className="font-medium">{t.tender_type}</TableCell>
                    <TableCell>{t.cnt}</TableCell>
                    <TableCell className="tabular-nums">{formatINR(Number(t.total))}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Day-End (Z) Reports</CardTitle></CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Bills</TableHead><TableHead>Sales</TableHead><TableHead>Variance</TableHead></TableRow></TableHeader>
              <TableBody>
                {data.zReports.length === 0 ? (
                  <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground">No Z-reports closed yet.</TableCell></TableRow>
                ) : data.zReports.map((z) => (
                  <TableRow key={z.id}>
                    <TableCell>{formatISTDate(z.business_date)}</TableCell>
                    <TableCell>{z.bill_count}</TableCell>
                    <TableCell className="tabular-nums">{formatINR(Number(z.grand_total_sum_minor))}</TableCell>
                    <TableCell className="tabular-nums">{formatINR(Number(z.variance_minor))}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
