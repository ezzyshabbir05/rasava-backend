import { asc, eq } from 'drizzle-orm';
import { customers as customersTable } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatINR } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export const metadata = { title: 'Guest Directory' };

export default async function CrmGuestsPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.crm.manage');

  const rows = await withTenantTx(ctx.tenantId, (tx) =>
    tx
      .select({
        id: customersTable.id,
        displayName: customersTable.displayName,
        phone: customersTable.phone,
        creditLimitMinor: customersTable.creditLimitMinor,
        creditBalanceMinor: customersTable.creditBalanceMinor,
        isCreditAllowed: customersTable.isCreditAllowed,
        isBlocked: customersTable.isBlocked,
      })
      .from(customersTable)
      .where(eq(customersTable.outletId, outlet.outletId))
      .orderBy(asc(customersTable.displayName))
      .limit(200),
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Guest Directory" description="All synced guest profiles for this outlet." />
      <Card>
        <CardContent>
          <Table>
            <TableHeader><TableRow>
              <TableHead>Guest</TableHead><TableHead>Phone</TableHead><TableHead>Khata Balance</TableHead>
              <TableHead>Credit Limit</TableHead><TableHead className="text-center">Status</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No guests synced yet.</TableCell></TableRow>
              ) : rows.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="font-medium">{c.displayName}</TableCell>
                  <TableCell className="font-mono text-xs">{c.phone}</TableCell>
                  <TableCell className="tabular-nums">{formatINR(Number(c.creditBalanceMinor))}</TableCell>
                  <TableCell className="tabular-nums">{formatINR(Number(c.creditLimitMinor))}</TableCell>
                  <TableCell className="text-center">
                    {c.isBlocked ? (
                      <Badge variant="destructive">Blocked</Badge>
                    ) : c.isCreditAllowed ? (
                      <Badge variant="success">Credit enabled</Badge>
                    ) : (
                      <Badge variant="secondary">Standard</Badge>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
