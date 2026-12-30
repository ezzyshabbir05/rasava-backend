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

  const customers = await withTenantTx(ctx.tenantId, async (client) => {
    const res = await client.query<{
      id: string;
      display_name: string;
      phone: string;
      credit_limit_minor: string;
      credit_balance_minor: string;
    }>(
      `SELECT id, display_name, phone, credit_limit_minor::text AS credit_limit_minor,
              credit_balance_minor::text AS credit_balance_minor
       FROM customers
       WHERE outlet_id = $1 AND (is_credit_allowed = TRUE OR credit_balance_minor <> 0)
       ORDER BY credit_balance_minor DESC LIMIT 200`,
      [outlet.outletId],
    );
    return res.rows;
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Khata Balances" description="Guests with house credit enabled or outstanding dues." />
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Guest</TableHead><TableHead>Phone</TableHead><TableHead>Outstanding</TableHead>
              <TableHead>Limit</TableHead><TableHead>Status</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {customers.length === 0 ? (
                <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No khata accounts active.</TableCell></TableRow>
              ) : customers.map((c) => {
                const over = Number(c.credit_balance_minor) > Number(c.credit_limit_minor);
                return (
                  <TableRow key={c.id}>
                    <TableCell className="font-medium">{c.display_name}</TableCell>
                    <TableCell className="font-mono text-xs">{c.phone}</TableCell>
                    <TableCell className="tabular-nums font-medium">{formatINR(Number(c.credit_balance_minor))}</TableCell>
                    <TableCell className="tabular-nums">{formatINR(Number(c.credit_limit_minor))}</TableCell>
                    <TableCell>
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
