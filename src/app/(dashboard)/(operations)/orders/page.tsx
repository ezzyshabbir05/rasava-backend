import { desc, eq } from 'drizzle-orm';
import { orders as ordersTable } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatISTDateTime } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export const metadata = { title: 'Orders' };

export default async function OrdersPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.operations.view');

  const orders = await withTenantTx(ctx.tenantId, (tx) =>
    tx
      .select({
        id: ordersTable.id,
        orderNumber: ordersTable.orderNumber,
        orderChannelCode: ordersTable.orderChannelCode,
        tableCode: ordersTable.tableCode,
        status: ordersTable.status,
        createdByName: ordersTable.createdByName,
        createdAt: ordersTable.createdAt,
      })
      .from(ordersTable)
      .where(eq(ordersTable.outletId, outlet.outletId))
      .orderBy(desc(ordersTable.createdAt))
      .limit(150),
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Orders" description="Open and completed guest checks synced from the Master Station." />
      <Card>
        <CardContent>
          <Table>
            <TableHeader><TableRow>
              <TableHead>Order #</TableHead><TableHead>Channel</TableHead><TableHead>Table</TableHead>
              <TableHead className="text-center">Status</TableHead><TableHead>Staff</TableHead><TableHead>Created</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {orders.length === 0 ? (
                <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground">No synced orders yet.</TableCell></TableRow>
              ) : orders.map((o) => (
                <TableRow key={o.id}>
                  <TableCell className="font-mono text-xs">{o.orderNumber}</TableCell>
                  <TableCell>{o.orderChannelCode}</TableCell>
                  <TableCell>{o.tableCode ?? '—'}</TableCell>
                  <TableCell className="text-center"><Badge variant="outline">{o.status}</Badge></TableCell>
                  <TableCell>{o.createdByName || '—'}</TableCell>
                  <TableCell>{formatISTDateTime(o.createdAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
