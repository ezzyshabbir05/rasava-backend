import { desc, eq } from 'drizzle-orm';
import { purchaseOrders } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatINR, formatISTDate } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export const metadata = { title: 'Purchase Orders' };

export default async function PurchaseOrdersPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.procurement.manage');

  const pos = await withTenantTx(ctx.tenantId, (tx) =>
    tx
      .select({
        id: purchaseOrders.id,
        poNumber: purchaseOrders.poNumber,
        status: purchaseOrders.status,
        totalMinor: purchaseOrders.totalMinor,
        createdAt: purchaseOrders.createdAt,
      })
      .from(purchaseOrders)
      .where(eq(purchaseOrders.outletId, outlet.outletId))
      .orderBy(desc(purchaseOrders.createdAt))
      .limit(150),
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Purchase Orders" description="Draft, sent, and fulfilled supplier purchase orders." />
      <Card>
        <CardContent>
          <Table>
            <TableHeader><TableRow>
              <TableHead>PO #</TableHead><TableHead>Status</TableHead><TableHead>Total</TableHead><TableHead>Created</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {pos.length === 0 ? (
                <TableRow><TableCell colSpan={4} className="py-8 text-center text-muted-foreground">No purchase orders yet.</TableCell></TableRow>
              ) : pos.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="font-mono text-xs">{p.poNumber}</TableCell>
                  <TableCell><Badge variant="outline">{p.status}</Badge></TableCell>
                  <TableCell className="tabular-nums">{formatINR(Number(p.totalMinor))}</TableCell>
                  <TableCell>{formatISTDate(p.createdAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
