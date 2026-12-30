import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatINR, formatISTDate } from '@/lib/format';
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

export const metadata = { title: 'Procurement' };

export default async function ProcurementPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.procurement.manage',
  );

  const data = await withTenantTx(ctx.tenantId, async (client) => {
    const suppliers = await client.query<{
      id: string;
      name: string;
      contact_person: string;
      phone: string;
      payment_terms_days: number;
    }>(
      `SELECT id, name, contact_person, phone, payment_terms_days
       FROM suppliers WHERE is_active = TRUE ORDER BY name ASC`,
    );
    const pos = await client.query<{
      id: string;
      po_number: string;
      status: string;
      total_minor: string;
      created_at: Date;
    }>(
      `SELECT id, po_number, status, total_minor::text AS total_minor, created_at
       FROM purchase_orders WHERE outlet_id = $1 ORDER BY created_at DESC LIMIT 100`,
      [outlet.outletId],
    );
    const grns = await client.query<{
      id: string;
      grn_number: string;
      payment_status: string;
      total_minor: string;
      received_at: Date;
    }>(
      `SELECT id, grn_number, payment_status, total_minor::text AS total_minor, received_at
       FROM goods_receipt_notes WHERE outlet_id = $1 ORDER BY received_at DESC LIMIT 100`,
      [outlet.outletId],
    );
    return { suppliers: suppliers.rows, pos: pos.rows, grns: grns.rows };
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Procurement"
        description="Suppliers, purchase orders, and goods receipt notes (GRN)."
      />
      <Tabs defaultValue="suppliers">
        <TabsList>
          <TabsTrigger value="suppliers">Suppliers ({data.suppliers.length})</TabsTrigger>
          <TabsTrigger value="pos">POs ({data.pos.length})</TabsTrigger>
          <TabsTrigger value="grns">GRNs ({data.grns.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="suppliers">
          <Card><CardContent className="p-0">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Supplier</TableHead><TableHead>Contact</TableHead><TableHead>Phone</TableHead><TableHead>Terms (days)</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {data.suppliers.length === 0 ? (
                  <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground">No suppliers added yet.</TableCell></TableRow>
                ) : data.suppliers.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell className="font-medium">{s.name}</TableCell>
                    <TableCell>{s.contact_person || '—'}</TableCell>
                    <TableCell>{s.phone || '—'}</TableCell>
                    <TableCell>{s.payment_terms_days}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>

        <TabsContent value="pos">
          <Card><CardContent className="p-0">
            <Table>
              <TableHeader><TableRow>
                <TableHead>PO #</TableHead><TableHead>Status</TableHead><TableHead>Total</TableHead><TableHead>Created</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {data.pos.length === 0 ? (
                  <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground">No purchase orders yet.</TableCell></TableRow>
                ) : data.pos.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="font-mono text-xs">{p.po_number}</TableCell>
                    <TableCell><Badge variant="outline">{p.status}</Badge></TableCell>
                    <TableCell className="tabular-nums">{formatINR(Number(p.total_minor))}</TableCell>
                    <TableCell>{formatISTDate(p.created_at)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>

        <TabsContent value="grns">
          <Card><CardContent className="p-0">
            <Table>
              <TableHeader><TableRow>
                <TableHead>GRN #</TableHead><TableHead>Payment</TableHead><TableHead>Total</TableHead><TableHead>Received</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {data.grns.length === 0 ? (
                  <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground">No GRNs recorded yet.</TableCell></TableRow>
                ) : data.grns.map((g) => (
                  <TableRow key={g.id}>
                    <TableCell className="font-mono text-xs">{g.grn_number}</TableCell>
                    <TableCell><Badge variant="secondary">{g.payment_status}</Badge></TableCell>
                    <TableCell className="tabular-nums">{formatINR(Number(g.total_minor))}</TableCell>
                    <TableCell>{formatISTDate(g.received_at)}</TableCell>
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
