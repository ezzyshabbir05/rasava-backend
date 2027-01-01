import { count, desc, eq, sql } from 'drizzle-orm';
import { payments } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatINR } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export const metadata = { title: 'Tender Breakdown' };

export default async function ReportsTendersPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.reports.view');

  const tenders = await withTenantTx(ctx.tenantId, (tx) =>
    tx
      .select({
        tenderType: payments.tenderType,
        total: sql<string>`SUM(CASE WHEN ${payments.paymentType} = 'REFUND' THEN -${payments.amountMinor} ELSE ${payments.amountMinor} END)`,
        cnt: count(),
      })
      .from(payments)
      .where(eq(payments.outletId, outlet.outletId))
      .groupBy(payments.tenderType)
      .orderBy(desc(sql`SUM(CASE WHEN ${payments.paymentType} = 'REFUND' THEN -${payments.amountMinor} ELSE ${payments.amountMinor} END)`)),
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Tender Breakdown" description="Totals split across Cash, UPI, Card, and Khata payments." />
      <Card>
        <CardContent>
          <Table>
            <TableHeader><TableRow><TableHead>Tender</TableHead><TableHead>Transactions</TableHead><TableHead>Total Collected</TableHead></TableRow></TableHeader>
            <TableBody>
              {tenders.length === 0 ? (
                <TableRow><TableCell colSpan={3} className="py-8 text-center text-muted-foreground">No payments recorded yet.</TableCell></TableRow>
              ) : tenders.map((t) => (
                <TableRow key={t.tenderType}>
                  <TableCell className="font-medium">{t.tenderType}</TableCell>
                  <TableCell>{t.cnt}</TableCell>
                  <TableCell className="tabular-nums font-medium">{formatINR(Number(t.total))}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
