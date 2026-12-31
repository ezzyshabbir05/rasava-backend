import { desc, eq } from 'drizzle-orm';
import { goodsReceiptNotes } from '@/db/schema';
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

  const grns = await withTenantTx(ctx.tenantId, (tx) =>
    tx
      .select({
        id: goodsReceiptNotes.id,
        grnNumber: goodsReceiptNotes.grnNumber,
        paymentStatus: goodsReceiptNotes.paymentStatus,
        totalMinor: goodsReceiptNotes.totalMinor,
        receivedAt: goodsReceiptNotes.receivedAt,
      })
      .from(goodsReceiptNotes)
      .where(eq(goodsReceiptNotes.outletId, outlet.outletId))
      .orderBy(desc(goodsReceiptNotes.receivedAt))
      .limit(150),
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Goods Receipts (GRN)" description="Received stock invoices and payment status." />
      <Card>
        <CardContent>
          <Table>
            <TableHeader><TableRow>
              <TableHead>GRN #</TableHead><TableHead>Payment</TableHead><TableHead>Total</TableHead><TableHead>Received</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {grns.length === 0 ? (
                <TableRow><TableCell colSpan={4} className="py-8 text-center text-muted-foreground">No GRNs recorded yet.</TableCell></TableRow>
              ) : grns.map((g) => (
                <TableRow key={g.id}>
                  <TableCell className="font-mono text-xs">{g.grnNumber}</TableCell>
                  <TableCell><Badge variant="secondary">{g.paymentStatus}</Badge></TableCell>
                  <TableCell className="tabular-nums">{formatINR(Number(g.totalMinor))}</TableCell>
                  <TableCell>{formatISTDate(g.receivedAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
