'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { createCategoryAction } from '@/app/actions/menu-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function CategoriesClient({
  outletId,
  categories,
}: {
  outletId: string;
  categories: Array<{ id: string; name: string; itemCount: number }>;
}) {
  const router = useRouter();
  const [name, setName] = useState('');

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const res = await createCategoryAction({ outletId, name });
    if (!res.ok) return void toast.error(res.error);
    toast.success('Category added & synced to POS.');
    setName('');
    router.refresh();
  }

  return (
    <div className="space-y-6">
      <Card className="max-w-lg">
        <CardHeader><CardTitle className="text-base">Add Category</CardTitle></CardHeader>
        <CardContent>
          <form onSubmit={onSubmit} className="flex gap-2">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Starters, Beverages…" required />
            <Button type="submit">Add</Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader><TableRow><TableHead>Category</TableHead><TableHead>Active Dishes</TableHead></TableRow></TableHeader>
            <TableBody>
              {categories.length === 0 ? (
                <TableRow><TableCell colSpan={2} className="py-8 text-center text-muted-foreground">No categories yet.</TableCell></TableRow>
              ) : categories.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="font-medium">{c.name}</TableCell>
                  <TableCell><Badge variant="secondary">{c.itemCount}</Badge></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
