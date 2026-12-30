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

  const pos = await withTenantTx(ctx.tenantId, async (client) => {
    const res = await client.query<{ id: string; po_number: string; status: string; total_minor: string; created_at: Date }>(
      `SELECT id, po_number, status, total_minor::text AS total_minor, created_at
       FROM purchase_orders WHERE outlet_id = $1 ORDER BY created_at DESC LIMIT 150`,
      [outlet.outletId],
    );
    return res.rows;
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Purchase Orders" description="Draft, sent, and fulfilled supplier purchase orders." />
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader><TableRow>
              <TableHead>PO #</TableHead><TableHead>Status</TableHead><TableHead>Total</TableHead><TableHead>Created</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {pos.length === 0 ? (
                <TableRow><TableCell colSpan={4} className="py-8 text-center text-muted-foreground">No purchase orders yet.</TableCell></TableRow>
              ) : pos.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="font-mono text-xs">{p.po_number}</TableCell>
                  <TableCell><Badge variant="outline">{p.status}</Badge></TableCell>
                  <TableCell className="tabular-nums">{formatINR(Number(p.total_minor))}</TableCell>
                  <TableCell>{formatISTDate(p.created_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
