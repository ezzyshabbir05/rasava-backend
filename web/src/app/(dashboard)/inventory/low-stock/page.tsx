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

  const items = await withTenantTx(ctx.tenantId, async (client) => {
    const res = await client.query<{
      id: string; name: string; category: string; base_unit_code: string;
      current_stock_th: string; reorder_level_th: string;
    }>(
      `SELECT id, name, category, base_unit_code,
              current_stock_th::text AS current_stock_th, reorder_level_th::text AS reorder_level_th
       FROM inventory_items
       WHERE outlet_id = $1 AND is_active = TRUE AND current_stock_th <= reorder_level_th
       ORDER BY (reorder_level_th - current_stock_th) DESC LIMIT 200`,
      [outlet.outletId],
    );
    return res.rows;
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Low Stock Alerts" description="Items currently at or below their reorder level." />
      <Card>
        <CardContent className="p-0">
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
                  <TableCell className="font-medium text-destructive">{formatQty(Number(i.current_stock_th), i.base_unit_code)}</TableCell>
                  <TableCell>{formatQty(Number(i.reorder_level_th), i.base_unit_code)}</TableCell>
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
