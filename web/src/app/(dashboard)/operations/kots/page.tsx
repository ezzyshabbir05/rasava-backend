import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatISTDateTime } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export const metadata = { title: 'Kitchen (KOTs)' };

export default async function KotsPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.operations.view');

  const kots = await withTenantTx(ctx.tenantId, async (client) => {
    const res = await client.query<{
      id: string;
      kot_number: string;
      station_code: string;
      kot_type: string;
      kitchen_status: string;
      created_at: Date;
    }>(
      `SELECT id, kot_number, station_code, kot_type, kitchen_status, created_at
       FROM kitchen_order_tickets WHERE outlet_id = $1 ORDER BY created_at DESC LIMIT 150`,
      [outlet.outletId],
    );
    return res.rows;
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Kitchen (KOTs)" description="Prep tickets fired across kitchen stations." />
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader><TableRow>
              <TableHead>KOT #</TableHead><TableHead>Station</TableHead><TableHead>Type</TableHead>
              <TableHead>Status</TableHead><TableHead>Time</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {kots.length === 0 ? (
                <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No KOTs yet.</TableCell></TableRow>
              ) : kots.map((k) => (
                <TableRow key={k.id}>
                  <TableCell className="font-mono text-xs">{k.kot_number}</TableCell>
                  <TableCell>{k.station_code}</TableCell>
                  <TableCell>{k.kot_type}</TableCell>
                  <TableCell><Badge variant="secondary">{k.kitchen_status}</Badge></TableCell>
                  <TableCell>{formatISTDateTime(k.created_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
