'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  createCategoryAction,
  createMenuItemAction,
  toggleItemAvailabilityAction,
} from '@/app/actions/menu-actions';
import { formatINR, parsePaiseFromRupees } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

export interface CategoryView {
  id: string;
  name: string;
}

export interface MenuItemView {
  id: string;
  categoryName: string;
  name: string;
  dietaryType: string;
  basePriceMinor: number;
  gstRateBps: number;
  isAvailable: boolean;
}

export function MenuClient({
  outletId,
  categories,
  items,
}: {
  outletId: string;
  categories: CategoryView[];
  items: MenuItemView[];
}) {
  const router = useRouter();
  const [catName, setCatName] = useState('');
  const [itemName, setItemName] = useState('');
  const [categoryId, setCategoryId] = useState(categories[0]?.id ?? '');
  const [priceRs, setPriceRs] = useState('');
  const [diet, setDiet] = useState<'VEG' | 'NON_VEG' | 'EGG'>('VEG');
  const [gstBps, setGstBps] = useState('500');

  async function onAddCategory(e: React.FormEvent) {
    e.preventDefault();
    const res = await createCategoryAction({ outletId, name: catName });
    if (!res.ok) return void toast.error(res.error);
    toast.success('Category added.');
    setCatName('');
    router.refresh();
  }

  async function onAddItem(e: React.FormEvent) {
    e.preventDefault();
    if (!categoryId) return void toast.error('Create a category first.');
    const res = await createMenuItemAction({
      outletId,
      categoryId,
      name: itemName,
      dietaryType: diet,
      basePriceMinor: parsePaiseFromRupees(priceRs),
      gstRateBps: Number(gstBps),
    });
    if (!res.ok) return void toast.error(res.error);
    toast.success(res.message ?? 'Dish added.');
    setItemName('');
    setPriceRs('');
    router.refresh();
  }

  async function onToggle(item: MenuItemView) {
    const res = await toggleItemAvailabilityAction(outletId, item.id, !item.isAvailable);
    if (!res.ok) return void toast.error(res.error);
    router.refresh();
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Add Category</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={onAddCategory} className="flex gap-2">
              <Input
                value={catName}
                onChange={(e) => setCatName(e.target.value)}
                placeholder="Starters, Beverages…"
                required
              />
              <Button type="submit">Add</Button>
            </form>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-base">Add Dish</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={onAddItem} className="grid gap-2 sm:grid-cols-6">
              <Input
                className="sm:col-span-2"
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                placeholder="Dish name"
                required
              />
              <Select value={categoryId} onValueChange={setCategoryId}>
                <SelectTrigger><SelectValue placeholder="Category" /></SelectTrigger>
                <SelectContent>
                  {categories.map((c) => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                type="number"
                step="0.01"
                min="0"
                value={priceRs}
                onChange={(e) => setPriceRs(e.target.value)}
                placeholder="₹ Price"
                required
              />
              <Select value={diet} onValueChange={(v) => setDiet(v as 'VEG' | 'NON_VEG' | 'EGG')}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="VEG">Veg</SelectItem>
                  <SelectItem value="NON_VEG">Non-Veg</SelectItem>
                  <SelectItem value="EGG">Egg</SelectItem>
                </SelectContent>
              </Select>
              <Select value={gstBps} onValueChange={setGstBps}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="0">0%</SelectItem>
                  <SelectItem value="500">5%</SelectItem>
                  <SelectItem value="1200">12%</SelectItem>
                  <SelectItem value="1800">18%</SelectItem>
                </SelectContent>
              </Select>
              <Button type="submit" className="sm:col-span-6 sm:w-fit">Add dish</Button>
            </form>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Dish</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Diet</TableHead>
                <TableHead>Price</TableHead>
                <TableHead>GST</TableHead>
                <TableHead>Available</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-muted-foreground">
                    No dishes configured yet.
                  </TableCell>
                </TableRow>
              ) : (
                items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="font-medium">{item.name}</TableCell>
                    <TableCell>{item.categoryName}</TableCell>
                    <TableCell>
                      <Badge variant={item.dietaryType === 'VEG' ? 'success' : 'secondary'}>
                        {item.dietaryType}
                      </Badge>
                    </TableCell>
                    <TableCell className="tabular-nums">{formatINR(item.basePriceMinor)}</TableCell>
                    <TableCell>{item.gstRateBps / 100}%</TableCell>
                    <TableCell>
                      <Switch checked={item.isAvailable} onCheckedChange={() => void onToggle(item)} />
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
