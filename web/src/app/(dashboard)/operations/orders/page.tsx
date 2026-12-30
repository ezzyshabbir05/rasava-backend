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

  const orders = await withTenantTx(ctx.tenantId, async (client) => {
    const res = await client.query<{
      id: string;
      order_number: string;
      order_channel_code: string;
      table_code: string | null;
      status: string;
      created_by_name: string;
      created_at: Date;
    }>(
      `SELECT id, order_number, order_channel_code, table_code, status, created_by_name, created_at
       FROM orders WHERE outlet_id = $1 ORDER BY created_at DESC LIMIT 150`,
      [outlet.outletId],
    );
    return res.rows;
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Orders" description="Open and completed guest checks synced from the Master Station." />
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Order #</TableHead><TableHead>Channel</TableHead><TableHead>Table</TableHead>
              <TableHead>Status</TableHead><TableHead>Staff</TableHead><TableHead>Created</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {orders.length === 0 ? (
                <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground">No synced orders yet.</TableCell></TableRow>
              ) : orders.map((o) => (
                <TableRow key={o.id}>
                  <TableCell className="font-mono text-xs">{o.order_number}</TableCell>
                  <TableCell>{o.order_channel_code}</TableCell>
                  <TableCell>{o.table_code ?? '—'}</TableCell>
                  <TableCell><Badge variant="outline">{o.status}</Badge></TableCell>
                  <TableCell>{o.created_by_name || '—'}</TableCell>
                  <TableCell>{formatISTDateTime(o.created_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
