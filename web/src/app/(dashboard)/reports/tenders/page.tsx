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

  const tenders = await withTenantTx(ctx.tenantId, async (client) => {
    const res = await client.query<{ tender_type: string; total: string; cnt: string }>(
      `SELECT tender_type, SUM(amount_minor)::text AS total, COUNT(*)::text AS cnt
       FROM payments WHERE outlet_id = $1 AND payment_type = 'PAYMENT'
       GROUP BY tender_type ORDER BY SUM(amount_minor) DESC`,
      [outlet.outletId],
    );
    return res.rows;
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Tender Breakdown" description="Totals split across Cash, UPI, Card, and Khata payments." />
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader><TableRow><TableHead>Tender</TableHead><TableHead>Transactions</TableHead><TableHead>Total Collected</TableHead></TableRow></TableHeader>
            <TableBody>
              {tenders.length === 0 ? (
                <TableRow><TableCell colSpan={3} className="py-8 text-center text-muted-foreground">No payments recorded yet.</TableCell></TableRow>
              ) : tenders.map((t) => (
                <TableRow key={t.tender_type}>
                  <TableCell className="font-medium">{t.tender_type}</TableCell>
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
