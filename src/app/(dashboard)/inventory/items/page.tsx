import { and, asc, eq } from 'drizzle-orm';
import { inventoryItems } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatQty } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export const metadata = { title: 'Stock Items' };

export default async function InventoryItemsPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.inventory.manage');

  const items = await withTenantTx(ctx.tenantId, (tx) =>
    tx
      .select({
        id: inventoryItems.id,
        name: inventoryItems.name,
        category: inventoryItems.category,
        itemClass: inventoryItems.itemClass,
        baseUnitCode: inventoryItems.baseUnitCode,
        currentStockTh: inventoryItems.currentStockTh,
        reorderLevelTh: inventoryItems.reorderLevelTh,
      })
      .from(inventoryItems)
      .where(and(eq(inventoryItems.outletId, outlet.outletId), eq(inventoryItems.isActive, true)))
      .orderBy(asc(inventoryItems.category), asc(inventoryItems.name))
      .limit(200),
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Stock Items" description="All tracked raw materials, semi-finished prep, and reorder levels." />
      <Card>
        <CardContent>
          <Table>
            <TableHeader><TableRow>
              <TableHead>Item</TableHead><TableHead>Category</TableHead><TableHead>Class</TableHead>
              <TableHead>On Hand</TableHead><TableHead>Reorder Level</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {items.length === 0 ? (
                <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No inventory items configured yet.</TableCell></TableRow>
              ) : items.map((i) => {
                const low = Number(i.currentStockTh) <= Number(i.reorderLevelTh);
                return (
                  <TableRow key={i.id}>
                    <TableCell className="font-medium">{i.name}</TableCell>
                    <TableCell>{i.category}</TableCell>
                    <TableCell><Badge variant="outline">{i.itemClass}</Badge></TableCell>
                    <TableCell className={low ? 'font-medium text-destructive' : ''}>{formatQty(Number(i.currentStockTh), i.baseUnitCode)}</TableCell>
                    <TableCell>{formatQty(Number(i.reorderLevelTh), i.baseUnitCode)}</TableCell>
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
