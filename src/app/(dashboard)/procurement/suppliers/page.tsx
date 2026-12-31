import { asc, eq } from 'drizzle-orm';
import { suppliers as suppliersTable } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { PageHeader } from '@/components/shell/page-header';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export const metadata = { title: 'Suppliers' };

export default async function SuppliersPage() {
  const base = await requireWebAccess();
  const { ctx } = await requireOutletPermission(base.activeOutlet.outletId, 'web.procurement.manage');

  const rows = await withTenantTx(ctx.tenantId, (tx) =>
    tx
      .select({
        id: suppliersTable.id,
        name: suppliersTable.name,
        contactPerson: suppliersTable.contactPerson,
        phone: suppliersTable.phone,
        paymentTermsDays: suppliersTable.paymentTermsDays,
      })
      .from(suppliersTable)
      .where(eq(suppliersTable.isActive, true))
      .orderBy(asc(suppliersTable.name)),
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Suppliers" description="Vendor directory and default payment terms." />
      <Card>
        <CardContent>
          <Table>
            <TableHeader><TableRow>
              <TableHead>Supplier</TableHead><TableHead>Contact</TableHead><TableHead>Phone</TableHead><TableHead>Terms (days)</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow><TableCell colSpan={4} className="py-8 text-center text-muted-foreground">No suppliers added yet.</TableCell></TableRow>
              ) : rows.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="font-medium">{s.name}</TableCell>
                  <TableCell>{s.contactPerson || '—'}</TableCell>
                  <TableCell>{s.phone || '—'}</TableCell>
                  <TableCell>{s.paymentTermsDays}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
