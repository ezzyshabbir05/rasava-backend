import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatQty } from '@/lib/format';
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

export const metadata = { title: 'Inventory' };

export default async function InventoryPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.inventory.manage',
  );

  const items = await withTenantTx(ctx.tenantId, async (client) => {
    const res = await client.query<{
      id: string;
      name: string;
      category: string;
      item_class: string;
      base_unit_code: string;
      current_stock_th: string;
      reorder_level_th: string;
    }>(
      `SELECT id, name, category, item_class, base_unit_code,
              current_stock_th::text AS current_stock_th, reorder_level_th::text AS reorder_level_th
       FROM inventory_items
       WHERE outlet_id = $1 AND is_active = TRUE
       ORDER BY category ASC, name ASC LIMIT 200`,
      [outlet.outletId],
    );
    return res.rows;
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Inventory"
        description="Raw materials, semi-finished prep, and reorder levels."
      />
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Item</TableHead><TableHead>Category</TableHead><TableHead>Class</TableHead>
              <TableHead>On Hand</TableHead><TableHead>Reorder Level</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {items.length === 0 ? (
                <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground">No inventory items configured yet.</TableCell></TableRow>
              ) : items.map((i) => {
                const low = Number(i.current_stock_th) <= Number(i.reorder_level_th);
                return (
                  <TableRow key={i.id}>
                    <TableCell className="font-medium">{i.name}</TableCell>
                    <TableCell>{i.category}</TableCell>
                    <TableCell><Badge variant="outline">{i.item_class}</Badge></TableCell>
                    <TableCell className={low ? 'font-medium text-destructive' : ''}>
                      {formatQty(Number(i.current_stock_th), i.base_unit_code)}
                    </TableCell>
                    <TableCell>{formatQty(Number(i.reorder_level_th), i.base_unit_code)}</TableCell>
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
