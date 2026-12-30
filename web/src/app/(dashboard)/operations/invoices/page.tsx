import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatINR, formatISTDateTime } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export const metadata = { title: 'Invoices' };

export default async function InvoicesPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.operations.view');

  const invoices = await withTenantTx(ctx.tenantId, async (client) => {
    const res = await client.query<{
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
       FROM invoices WHERE outlet_id = $1 ORDER BY created_at DESC LIMIT 150`,
      [outlet.outletId],
    );
    return res.rows;
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Invoices" description="Issued GST tax invoices, bills of supply, and credit notes." />
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Invoice #</TableHead><TableHead>Type</TableHead><TableHead>Tax</TableHead>
              <TableHead>Total</TableHead><TableHead>Status</TableHead><TableHead>Date</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {invoices.length === 0 ? (
                <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground">No invoices yet.</TableCell></TableRow>
              ) : invoices.map((inv) => (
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
        </CardContent>
      </Card>
    </div>
  );
}
