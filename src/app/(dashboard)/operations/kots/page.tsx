import { desc, eq } from 'drizzle-orm';
import { kitchenOrderTickets } from '@/db/schema';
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

  const kots = await withTenantTx(ctx.tenantId, (tx) =>
    tx
      .select({
        id: kitchenOrderTickets.id,
        kotNumber: kitchenOrderTickets.kotNumber,
        stationCode: kitchenOrderTickets.stationCode,
        kotType: kitchenOrderTickets.kotType,
        kitchenStatus: kitchenOrderTickets.kitchenStatus,
        createdAt: kitchenOrderTickets.createdAt,
      })
      .from(kitchenOrderTickets)
      .where(eq(kitchenOrderTickets.outletId, outlet.outletId))
      .orderBy(desc(kitchenOrderTickets.createdAt))
      .limit(150),
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Kitchen (KOTs)" description="Prep tickets fired across kitchen stations." />
      <Card>
        <CardContent>
          <Table>
            <TableHeader><TableRow>
              <TableHead>KOT #</TableHead><TableHead>Station</TableHead><TableHead>Type</TableHead>
              <TableHead className="text-center">Status</TableHead><TableHead>Time</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {kots.length === 0 ? (
                <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No KOTs yet.</TableCell></TableRow>
              ) : kots.map((k) => (
                <TableRow key={k.id}>
                  <TableCell className="font-mono text-xs">{k.kotNumber}</TableCell>
                  <TableCell>{k.stationCode}</TableCell>
                  <TableCell>{k.kotType}</TableCell>
                  <TableCell className="text-center"><Badge variant="secondary">{k.kitchenStatus}</Badge></TableCell>
                  <TableCell>{formatISTDateTime(k.createdAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
