'use client';

import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { toggleItemAvailabilityAction } from '@/app/actions/menu-actions';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function AvailabilityBoardClient({
  outletId,
  items,
}: {
  outletId: string;
  items: Array<{ id: string; name: string; categoryName: string; isAvailable: boolean }>;
}) {
  const router = useRouter();

  async function onToggle(id: string, next: boolean) {
    const res = await toggleItemAvailabilityAction(outletId, id, next);
    if (!res.ok) return void toast.error(res.error);
    toast.success(next ? 'Marked available on POS.' : 'Marked out of stock (86).');
    router.refresh();
  }

  return (
    <Card>
      <CardContent className="p-0">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Dish</TableHead><TableHead>Category</TableHead><TableHead>Status</TableHead><TableHead>In Stock</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {items.length === 0 ? (
              <TableRow><TableCell colSpan={4} className="py-8 text-center text-muted-foreground">No dishes yet.</TableCell></TableRow>
            ) : items.map((item) => (
              <TableRow key={item.id}>
                <TableCell className="font-medium">{item.name}</TableCell>
                <TableCell>{item.categoryName}</TableCell>
                <TableCell>
                  <Badge variant={item.isAvailable ? 'success' : 'destructive'}>
                    {item.isAvailable ? 'Available' : 'Out of stock'}
                  </Badge>
                </TableCell>
                <TableCell>
                  <Switch checked={item.isAvailable} onCheckedChange={(v) => void onToggle(item.id, v)} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
