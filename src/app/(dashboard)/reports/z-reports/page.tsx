import { desc, eq } from 'drizzle-orm';
import { dayEndReports } from '@/db/schema';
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

  const zReports = await withTenantTx(ctx.tenantId, (tx) =>
    tx
      .select({
        id: dayEndReports.id,
        businessDate: dayEndReports.businessDate,
        billCount: dayEndReports.billCount,
        grandTotalSumMinor: dayEndReports.grandTotalSumMinor,
        varianceMinor: dayEndReports.varianceMinor,
        closedByName: dayEndReports.closedByName,
      })
      .from(dayEndReports)
      .where(eq(dayEndReports.outletId, outlet.outletId))
      .orderBy(desc(dayEndReports.businessDate))
      .limit(60),
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Day-End (Z) Reports" description="Closed fiscal days and cash drawer variances." />
      <Card>
        <CardContent>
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
                  <TableCell>{formatISTDate(z.businessDate)}</TableCell>
                  <TableCell>{z.billCount}</TableCell>
                  <TableCell className="tabular-nums font-medium">{formatINR(Number(z.grandTotalSumMinor))}</TableCell>
                  <TableCell className="tabular-nums">{formatINR(Number(z.varianceMinor))}</TableCell>
                  <TableCell>{z.closedByName || '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
