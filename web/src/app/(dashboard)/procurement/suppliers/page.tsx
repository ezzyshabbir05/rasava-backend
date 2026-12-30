import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { PageHeader } from '@/components/shell/page-header';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export const metadata = { title: 'Suppliers' };

export default async function SuppliersPage() {
  const base = await requireWebAccess();
  const { ctx } = await requireOutletPermission(base.activeOutlet.outletId, 'web.procurement.manage');

  const suppliers = await withTenantTx(ctx.tenantId, async (client) => {
    const res = await client.query<{
      id: string; name: string; contact_person: string; phone: string; payment_terms_days: number;
    }>(`SELECT id, name, contact_person, phone, payment_terms_days FROM suppliers WHERE is_active = TRUE ORDER BY name ASC`);
    return res.rows;
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Suppliers" description="Vendor directory and default payment terms." />
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Supplier</TableHead><TableHead>Contact</TableHead><TableHead>Phone</TableHead><TableHead>Terms (days)</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {suppliers.length === 0 ? (
                <TableRow><TableCell colSpan={4} className="py-8 text-center text-muted-foreground">No suppliers added yet.</TableCell></TableRow>
              ) : suppliers.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="font-medium">{s.name}</TableCell>
                  <TableCell>{s.contact_person || '—'}</TableCell>
                  <TableCell>{s.phone || '—'}</TableCell>
                  <TableCell>{s.payment_terms_days}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
