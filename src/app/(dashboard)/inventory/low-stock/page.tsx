import Link from 'next/link';
import { and, asc, desc, eq, gt, isNotNull, lte, sql } from 'drizzle-orm';
import { inventoryItems, stockBatches } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { loadFullInventorySettingsTx } from '@/lib/inventory-engine';
import { formatISTDate, formatQty } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export const metadata = { title: 'Low Stock Alerts' };

export default async function InventoryLowStockPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.inventory.manage');
  const istNowMs = Date.now() + 330 * 60 * 1000;
  const todayIst = new Date(istNowMs).toISOString().slice(0, 10);

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const settings = await loadFullInventorySettingsTx(tx, outlet.outletId);
    const items = await tx
      .select({
        id: inventoryItems.id,
        name: inventoryItems.name,
        category: inventoryItems.category,
        baseUnitCode: inventoryItems.baseUnitCode,
        currentStockTh: inventoryItems.currentStockTh,
        reorderLevelTh: inventoryItems.reorderLevelTh,
        parLevelTh: inventoryItems.parLevelTh,
      })
      .from(inventoryItems)
      .where(
        and(
          eq(inventoryItems.outletId, outlet.outletId),
          eq(inventoryItems.isActive, true),
          sql`${inventoryItems.reorderLevelTh} > 0`,
          lte(inventoryItems.currentStockTh, inventoryItems.reorderLevelTh),
        ),
      )
      .orderBy(desc(sql`${inventoryItems.reorderLevelTh} - ${inventoryItems.currentStockTh}`))
      .limit(200);

    const warnDays = settings.config.expiryWarningDays;
    const cutoff = new Date(istNowMs + warnDays * 86_400_000).toISOString().slice(0, 10);
    const batches = await tx
      .select({
        id: stockBatches.id,
        batchCode: stockBatches.batchCode,
        expiryDate: stockBatches.expiryDate,
        remainingQtyTh: stockBatches.remainingQtyTh,
        itemName: inventoryItems.name,
        baseUnitCode: inventoryItems.baseUnitCode,
      })
      .from(stockBatches)
      .innerJoin(inventoryItems, eq(inventoryItems.id, stockBatches.inventoryItemId))
      .where(
        and(
          eq(stockBatches.outletId, outlet.outletId),
          gt(stockBatches.remainingQtyTh, 0),
          isNotNull(stockBatches.expiryDate),
          lte(stockBatches.expiryDate, cutoff),
        ),
      )
      .orderBy(asc(stockBatches.expiryDate))
      .limit(100);

    return { warnDays, items, batches };
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <PageHeader
          title="Low Stock Alerts"
          description="Monitor items below reorder levels and batches expiring soon."
        />
        <div className="flex gap-2">
          <Button asChild variant="outline" size="sm"><Link href="/inventory/indents">Raise Indent</Link></Button>
          <Button asChild size="sm"><Link href="/inventory/purchase-orders">Create Draft PO</Link></Button>
        </div>
      </div>

      <Tabs defaultValue="low" className="space-y-4">
        <TabsList>
          <TabsTrigger value="low">Low Stock ({data.items.length})</TabsTrigger>
          <TabsTrigger value="expiry">Expiring in {data.warnDays}d ({data.batches.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="low">
          <Card><CardContent className="pt-4">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Item</TableHead><TableHead>Category</TableHead><TableHead>On Hand</TableHead>
                <TableHead>Reorder Level</TableHead><TableHead>Suggested Qty (to Par)</TableHead><TableHead className="text-center">Status</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {data.items.length === 0 ? (
                  <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground">All tracked items are above reorder levels.</TableCell></TableRow>
                ) : data.items.map((i) => {
                  const shortfall = Math.max(0, Number(i.parLevelTh || i.reorderLevelTh) - Number(i.currentStockTh));
                  return (
                    <TableRow key={i.id}>
                      <TableCell className="font-medium">{i.name}</TableCell>
                      <TableCell>{i.category}</TableCell>
                      <TableCell className="font-medium text-destructive">{formatQty(Number(i.currentStockTh), i.baseUnitCode)}</TableCell>
                      <TableCell>{formatQty(Number(i.reorderLevelTh), i.baseUnitCode)}</TableCell>
                      <TableCell>{formatQty(shortfall, i.baseUnitCode)}</TableCell>
                      <TableCell className="text-center"><Badge variant="destructive">Reorder</Badge></TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>

        <TabsContent value="expiry">
          <Card><CardContent className="pt-4">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Item</TableHead><TableHead>Batch Code</TableHead><TableHead>Remaining</TableHead><TableHead>Expiry Date</TableHead><TableHead className="text-center">Status</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {data.batches.length === 0 ? (
                  <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No batches expiring within {data.warnDays} days.</TableCell></TableRow>
                ) : data.batches.map((b) => {
                  const isExpired = b.expiryDate ? b.expiryDate < todayIst : false;
                  return (
                    <TableRow key={b.id}>
                      <TableCell className="font-medium">{b.itemName}</TableCell>
                      <TableCell className="font-mono text-xs">{b.batchCode}</TableCell>
                      <TableCell>{formatQty(Number(b.remainingQtyTh), b.baseUnitCode)}</TableCell>
                      <TableCell>{formatISTDate(b.expiryDate)}</TableCell>
                      <TableCell className="text-center"><Badge variant={isExpired ? 'destructive' : 'secondary'}>{isExpired ? 'Expired' : 'Expiring Soon'}</Badge></TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
