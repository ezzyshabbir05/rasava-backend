import { and, desc, eq, lte, sql } from 'drizzle-orm';
import { inventoryItems } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatQty } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export const metadata = { title: 'Low Stock Alerts' };

export default async function InventoryLowStockPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.inventory.manage');

  const items = await withTenantTx(ctx.tenantId, (tx) =>
    tx
      .select({
        id: inventoryItems.id,
        name: inventoryItems.name,
        category: inventoryItems.category,
        baseUnitCode: inventoryItems.baseUnitCode,
        currentStockTh: inventoryItems.currentStockTh,
        reorderLevelTh: inventoryItems.reorderLevelTh,
      })
      .from(inventoryItems)
      .where(
        and(
          eq(inventoryItems.outletId, outlet.outletId),
          eq(inventoryItems.isActive, true),
          lte(inventoryItems.currentStockTh, inventoryItems.reorderLevelTh),
        ),
      )
      .orderBy(desc(sql`${inventoryItems.reorderLevelTh} - ${inventoryItems.currentStockTh}`))
      .limit(200),
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Low Stock Alerts" description="Items currently at or below their reorder level." />
      <Card>
        <CardContent>
          <Table>
            <TableHeader><TableRow>
              <TableHead>Item</TableHead><TableHead>Category</TableHead><TableHead>On Hand</TableHead>
              <TableHead>Reorder Level</TableHead><TableHead>Status</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {items.length === 0 ? (
                <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">All tracked items are above reorder levels.</TableCell></TableRow>
              ) : items.map((i) => (
                <TableRow key={i.id}>
                  <TableCell className="font-medium">{i.name}</TableCell>
                  <TableCell>{i.category}</TableCell>
                  <TableCell className="font-medium text-destructive">{formatQty(Number(i.currentStockTh), i.baseUnitCode)}</TableCell>
                  <TableCell>{formatQty(Number(i.reorderLevelTh), i.baseUnitCode)}</TableCell>
                  <TableCell><Badge variant="destructive">Reorder</Badge></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
