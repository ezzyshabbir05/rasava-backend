import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatINR, formatISTDate } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export const metadata = { title: 'Goods Receipts (GRN)' };

export default async function GrnsPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.procurement.manage');

  const grns = await withTenantTx(ctx.tenantId, async (client) => {
    const res = await client.query<{ id: string; grn_number: string; payment_status: string; total_minor: string; received_at: Date }>(
      `SELECT id, grn_number, payment_status, total_minor::text AS total_minor, received_at
       FROM goods_receipt_notes WHERE outlet_id = $1 ORDER BY received_at DESC LIMIT 150`,
      [outlet.outletId],
    );
    return res.rows;
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Goods Receipts (GRN)" description="Received stock invoices and payment status." />
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader><TableRow>
              <TableHead>GRN #</TableHead><TableHead>Payment</TableHead><TableHead>Total</TableHead><TableHead>Received</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {grns.length === 0 ? (
                <TableRow><TableCell colSpan={4} className="py-8 text-center text-muted-foreground">No GRNs recorded yet.</TableCell></TableRow>
              ) : grns.map((g) => (
                <TableRow key={g.id}>
                  <TableCell className="font-mono text-xs">{g.grn_number}</TableCell>
                  <TableCell><Badge variant="secondary">{g.payment_status}</Badge></TableCell>
                  <TableCell className="tabular-nums">{formatINR(Number(g.total_minor))}</TableCell>
                  <TableCell>{formatISTDate(g.received_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
