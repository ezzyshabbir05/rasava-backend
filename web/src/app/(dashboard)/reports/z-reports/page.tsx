import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatINR, formatISTDate } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export const metadata = { title: 'Day-End (Z) Reports' };

export default async function ReportsZPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.reports.view');

  const zReports = await withTenantTx(ctx.tenantId, async (client) => {
    const res = await client.query<{
      id: string; business_date: string; bill_count: number;
      grand_total_sum_minor: string; variance_minor: string; closed_by_name: string;
    }>(
      `SELECT id, business_date::text AS business_date, bill_count,
              grand_total_sum_minor::text AS grand_total_sum_minor,
              variance_minor::text AS variance_minor, closed_by_name
       FROM day_end_reports WHERE outlet_id = $1 ORDER BY business_date DESC LIMIT 60`,
      [outlet.outletId],
    );
    return res.rows;
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Day-End (Z) Reports" description="Closed fiscal days and cash drawer variances." />
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Business Date</TableHead><TableHead>Bills</TableHead><TableHead>Sales</TableHead>
              <TableHead>Variance</TableHead><TableHead>Closed By</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {zReports.length === 0 ? (
                <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No Z-reports closed yet.</TableCell></TableRow>
              ) : zReports.map((z) => (
                <TableRow key={z.id}>
                  <TableCell>{formatISTDate(z.business_date)}</TableCell>
                  <TableCell>{z.bill_count}</TableCell>
                  <TableCell className="tabular-nums font-medium">{formatINR(Number(z.grand_total_sum_minor))}</TableCell>
                  <TableCell className="tabular-nums">{formatINR(Number(z.variance_minor))}</TableCell>
                  <TableCell>{z.closed_by_name || '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
