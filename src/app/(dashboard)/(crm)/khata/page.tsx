import { and, desc, eq, ne, or } from 'drizzle-orm';
import { customers as customersTable } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatINR } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export const metadata = { title: 'Khata Balances' };

export default async function CrmKhataPage() {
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
      })
      .from(customersTable)
      .where(
        and(
          eq(customersTable.outletId, outlet.outletId),
          or(eq(customersTable.isCreditAllowed, true), ne(customersTable.creditBalanceMinor, 0)),
        ),
      )
      .orderBy(desc(customersTable.creditBalanceMinor))
      .limit(200),
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Khata Balances" description="Guests with house credit enabled or outstanding dues." />
      <Card>
        <CardContent>
          <Table>
            <TableHeader><TableRow>
              <TableHead>Guest</TableHead><TableHead>Phone</TableHead><TableHead>Outstanding</TableHead>
              <TableHead>Limit</TableHead><TableHead className="text-center">Status</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No khata accounts active.</TableCell></TableRow>
              ) : rows.map((c) => {
                const over = Number(c.creditBalanceMinor) > Number(c.creditLimitMinor);
                return (
                  <TableRow key={c.id}>
                    <TableCell className="font-medium">{c.displayName}</TableCell>
                    <TableCell className="font-mono text-xs">{c.phone}</TableCell>
                    <TableCell className="tabular-nums font-medium">{formatINR(Number(c.creditBalanceMinor))}</TableCell>
                    <TableCell className="tabular-nums">{formatINR(Number(c.creditLimitMinor))}</TableCell>
                    <TableCell className="text-center">
                      <Badge variant={over ? 'destructive' : 'success'}>{over ? 'Over limit' : 'Active'}</Badge>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
