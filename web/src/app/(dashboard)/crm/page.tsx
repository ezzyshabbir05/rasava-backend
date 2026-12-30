import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatINR } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

export const metadata = { title: 'Guests & Khata' };

export default async function CrmPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.crm.manage',
  );

  const customers = await withTenantTx(ctx.tenantId, async (client) => {
    const res = await client.query<{
      id: string;
      display_name: string;
      phone: string;
      credit_limit_minor: string;
      credit_balance_minor: string;
      is_credit_allowed: boolean;
      is_blocked: boolean;
    }>(
      `SELECT id, display_name, phone, credit_limit_minor::text AS credit_limit_minor,
              credit_balance_minor::text AS credit_balance_minor, is_credit_allowed, is_blocked
       FROM customers WHERE outlet_id = $1 ORDER BY display_name ASC LIMIT 200`,
      [outlet.outletId],
    );
    return res.rows;
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Guests & Khata"
        description="Guest directory and house credit balances synced from POS."
      />
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Guest</TableHead><TableHead>Phone</TableHead><TableHead>Khata Balance</TableHead>
              <TableHead>Credit Limit</TableHead><TableHead>Status</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {customers.length === 0 ? (
                <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground">No guests synced yet.</TableCell></TableRow>
              ) : customers.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="font-medium">{c.display_name}</TableCell>
                  <TableCell className="font-mono text-xs">{c.phone}</TableCell>
                  <TableCell className="tabular-nums">{formatINR(Number(c.credit_balance_minor))}</TableCell>
                  <TableCell className="tabular-nums">{formatINR(Number(c.credit_limit_minor))}</TableCell>
                  <TableCell>
                    {c.is_blocked ? (
                      <Badge variant="destructive">Blocked</Badge>
                    ) : c.is_credit_allowed ? (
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
