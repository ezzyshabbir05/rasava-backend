import { desc, eq } from 'drizzle-orm';
import { invoices as invoicesTable } from '@/db/schema';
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

  const invoices = await withTenantTx(ctx.tenantId, (tx) =>
    tx
      .select({
        id: invoicesTable.id,
        invoiceNumber: invoicesTable.invoiceNumber,
        invoiceType: invoicesTable.invoiceType,
        grandTotalMinor: invoicesTable.grandTotalMinor,
        taxMinor: invoicesTable.taxMinor,
        status: invoicesTable.status,
        createdAt: invoicesTable.createdAt,
      })
      .from(invoicesTable)
      .where(eq(invoicesTable.outletId, outlet.outletId))
      .orderBy(desc(invoicesTable.createdAt))
      .limit(150),
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Invoices" description="Issued GST tax invoices, bills of supply, and credit notes." />
      <Card>
        <CardContent>
          <Table>
            <TableHeader><TableRow>
              <TableHead>Invoice #</TableHead><TableHead>Type</TableHead><TableHead>Tax</TableHead>
              <TableHead>Total</TableHead><TableHead className="text-center">Status</TableHead><TableHead>Date</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {invoices.length === 0 ? (
                <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground">No invoices yet.</TableCell></TableRow>
              ) : invoices.map((inv) => (
                <TableRow key={inv.id}>
                  <TableCell className="font-mono text-xs">{inv.invoiceNumber}</TableCell>
                  <TableCell>{inv.invoiceType}</TableCell>
                  <TableCell className="tabular-nums">{formatINR(Number(inv.taxMinor))}</TableCell>
                  <TableCell className="tabular-nums font-medium">{formatINR(Number(inv.grandTotalMinor))}</TableCell>
                  <TableCell className="text-center">
                    <Badge
                      variant={
                        inv.status === 'PAID'
                          ? 'success'
                          : inv.status === 'CANCELLED'
                            ? 'destructive'
                            : inv.status === 'REFUNDED' || inv.status === 'PARTIAL'
                              ? 'warning'
                              : 'secondary'
                      }
                    >
                      {inv.status}
                    </Badge>
                  </TableCell>
                  <TableCell>{formatISTDateTime(inv.createdAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
