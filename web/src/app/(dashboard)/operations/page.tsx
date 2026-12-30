import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatINR, formatISTDateTime } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

export const metadata = { title: 'Live Operations' };

export default async function OperationsPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.operations.view',
  );

  const data = await withTenantTx(ctx.tenantId, async (client) => {
    const orders = await client.query<{
      id: string;
      order_number: string;
      order_channel_code: string;
      table_code: string | null;
      status: string;
      created_by_name: string;
      created_at: Date;
    }>(
      `SELECT id, order_number, order_channel_code, table_code, status, created_by_name, created_at
       FROM orders WHERE outlet_id = $1 ORDER BY created_at DESC LIMIT 100`,
      [outlet.outletId],
    );
    const kots = await client.query<{
      id: string;
      kot_number: string;
      station_code: string;
      kot_type: string;
      kitchen_status: string;
      created_at: Date;
    }>(
      `SELECT id, kot_number, station_code, kot_type, kitchen_status, created_at
       FROM kitchen_order_tickets WHERE outlet_id = $1 ORDER BY created_at DESC LIMIT 100`,
      [outlet.outletId],
    );
    const invoices = await client.query<{
      id: string;
      invoice_number: string;
      invoice_type: string;
      grand_total_minor: string;
      tax_minor: string;
      status: string;
      created_at: Date;
    }>(
      `SELECT id, invoice_number, invoice_type, grand_total_minor::text AS grand_total_minor,
              tax_minor::text AS tax_minor, status, created_at
       FROM invoices WHERE outlet_id = $1 ORDER BY created_at DESC LIMIT 100`,
      [outlet.outletId],
    );
    return { orders: orders.rows, kots: kots.rows, invoices: invoices.rows };
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Live Operations"
        description="Real-time view of orders, KOTs, and invoices synced from the Master Station."
      />
      <Tabs defaultValue="orders">
        <TabsList>
          <TabsTrigger value="orders">Orders ({data.orders.length})</TabsTrigger>
          <TabsTrigger value="kots">KOTs ({data.kots.length})</TabsTrigger>
          <TabsTrigger value="invoices">Invoices ({data.invoices.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="orders">
          <Card><CardContent className="p-0">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Order #</TableHead><TableHead>Channel</TableHead><TableHead>Table</TableHead>
                <TableHead>Status</TableHead><TableHead>Staff</TableHead><TableHead>Created</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {data.orders.length === 0 ? (
                  <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground">No synced orders yet.</TableCell></TableRow>
                ) : data.orders.map((o) => (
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
          </CardContent></Card>
        </TabsContent>

        <TabsContent value="kots">
          <Card><CardContent className="p-0">
            <Table>
              <TableHeader><TableRow>
                <TableHead>KOT #</TableHead><TableHead>Station</TableHead><TableHead>Type</TableHead>
                <TableHead>Status</TableHead><TableHead>Time</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {data.kots.length === 0 ? (
                  <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground">No KOTs yet.</TableCell></TableRow>
                ) : data.kots.map((k) => (
                  <TableRow key={k.id}>
                    <TableCell className="font-mono text-xs">{k.kot_number}</TableCell>
                    <TableCell>{k.station_code}</TableCell>
                    <TableCell>{k.kot_type}</TableCell>
                    <TableCell><Badge variant="secondary">{k.kitchen_status}</Badge></TableCell>
                    <TableCell>{formatISTDateTime(k.created_at)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>

        <TabsContent value="invoices">
          <Card><CardContent className="p-0">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Invoice #</TableHead><TableHead>Type</TableHead><TableHead>Tax</TableHead>
                <TableHead>Total</TableHead><TableHead>Status</TableHead><TableHead>Date</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {data.invoices.length === 0 ? (
                  <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground">No invoices yet.</TableCell></TableRow>
                ) : data.invoices.map((inv) => (
                  <TableRow key={inv.id}>
                    <TableCell className="font-mono text-xs">{inv.invoice_number}</TableCell>
                    <TableCell>{inv.invoice_type}</TableCell>
                    <TableCell className="tabular-nums">{formatINR(Number(inv.tax_minor))}</TableCell>
                    <TableCell className="tabular-nums font-medium">{formatINR(Number(inv.grand_total_minor))}</TableCell>
                    <TableCell><Badge variant={inv.status === 'PAID' ? 'success' : 'secondary'}>{inv.status}</Badge></TableCell>
                    <TableCell>{formatISTDateTime(inv.created_at)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
