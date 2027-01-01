'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  createProductionBatchAction,
  deleteRecipeAction,
  saveRecipeAction,
} from '@/app/actions/inventory-master-actions';
import { formatINR, formatISTDateTime, formatQty } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';

interface InvItemOption {
  id: string;
  name: string;
  itemClass: string;
  baseUnitCode: string;
  units: string[];
}

interface RecipeRow {
  id: string;
  targetType: 'MENU_ITEM' | 'VARIATION' | 'ADDON_OPTION' | 'INVENTORY_ITEM';
  targetId: string;
  targetName: string;
  sellingPriceMinor: number;
  yieldQtyTh: number;
  yieldUnitCode: string;
  instructions: string;
  totalCostMinor: number;
  costPerYieldUnitMinor: number;
  lines: Array<{ inventoryItemId: string; itemName: string; unitCode: string; inputQtyTh: number; yieldLossBps: number }>;
}

interface BatchRow {
  id: string;
  batchNumber: string;
  itemName: string;
  outputQtyTh: number;
  outputUnitCode: string;
  totalCostMinor: number;
  producedBy: string;
  createdAt: string;
}

export function RecipesClient({
  outletId,
  invItems,
  dishes,
  recipes,
  batches,
}: {
  outletId: string;
  invItems: InvItemOption[];
  dishes: Array<{ id: string; name: string; basePriceMinor: number }>;
  recipes: RecipeRow[];
  batches: BatchRow[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [dlgOpen, setDlgOpen] = useState(false);
  const [targetType, setTargetType] = useState<'MENU_ITEM' | 'INVENTORY_ITEM'>('MENU_ITEM');
  const [targetId, setTargetId] = useState('');
  const [yieldQty, setYieldQty] = useState('1');
  const [yieldUnitCode, setYieldUnitCode] = useState('portion');
  const [instructions, setInstructions] = useState('');
  const [lines, setLines] = useState<Array<{ inventoryItemId: string; unitCode: string; qty: string; yieldLossPct: string }>>([]);

  const [prodOpen, setProdOpen] = useState(false);
  const [prodItemId, setProdItemId] = useState('');
  const [prodQty, setProdQty] = useState('1');
  const [prodUnit, setProdUnit] = useState('');
  const [prodExpiry, setProdExpiry] = useState('');
  const [prodNotes, setProdNotes] = useState('');

  const dishRecipes = recipes.filter((r) => r.targetType !== 'INVENTORY_ITEM');
  const subRecipes = recipes.filter((r) => r.targetType === 'INVENTORY_ITEM');
  const semiItems = invItems.filter((i) => i.itemClass === 'SEMI_FINISHED' || subRecipes.some((s) => s.targetId === i.id));

  function openNewRecipe(type: 'MENU_ITEM' | 'INVENTORY_ITEM') {
    setTargetType(type);
    setTargetId(type === 'MENU_ITEM' ? dishes[0]?.id ?? '' : invItems[0]?.id ?? '');
    setYieldQty('1');
    setYieldUnitCode(type === 'MENU_ITEM' ? 'portion' : invItems[0]?.baseUnitCode ?? 'g');
    setInstructions('');
    const first = invItems[0];
    setLines(first ? [{ inventoryItemId: first.id, unitCode: first.baseUnitCode, qty: '1', yieldLossPct: '0' }] : []);
    setDlgOpen(true);
  }

  function saveRecipe() {
    startTransition(async () => {
      const res = await saveRecipeAction({
        outletId,
        targetType,
        targetId,
        yieldQty: Number(yieldQty) || 1,
        yieldUnitCode,
        instructions,
        lines: lines
          .filter((l) => l.inventoryItemId && Number(l.qty) > 0)
          .map((l) => ({
            inventoryItemId: l.inventoryItemId,
            unitCode: l.unitCode,
            qty: Number(l.qty),
            yieldLossPct: Number(l.yieldLossPct) || 0,
          })),
      });
      if (!res.ok) return void toast.error(res.error);
      toast.success(res.message ?? 'Recipe saved.');
      setDlgOpen(false);
      router.refresh();
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" size="sm" onClick={() => openNewRecipe('INVENTORY_ITEM')}>+ Sub-Recipe</Button>
        <Button variant="outline" size="sm" onClick={() => { const first = semiItems[0] ?? invItems[0]; setProdItemId(first?.id ?? ''); setProdUnit(first?.baseUnitCode ?? 'g'); setProdOpen(true); }}>Log Production Batch</Button>
        <Button size="sm" onClick={() => openNewRecipe('MENU_ITEM')}>+ Dish Recipe</Button>
      </div>

      <Tabs defaultValue="dishes" className="space-y-4">
        <TabsList>
          <TabsTrigger value="dishes">Dish Recipes ({dishRecipes.length})</TabsTrigger>
          <TabsTrigger value="sub">Sub-Recipes / Semi-Finished ({subRecipes.length})</TabsTrigger>
          <TabsTrigger value="batches">Production Batches ({batches.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="dishes">
          <Card><CardContent className="pt-4">
            <Table>
              <TableHeader><TableRow><TableHead>Dish</TableHead><TableHead>Yield</TableHead><TableHead>Ingredients</TableHead><TableHead>Est. Cost</TableHead><TableHead>Selling Price</TableHead><TableHead>Food Cost %</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
              <TableBody>
                {dishRecipes.length === 0 ? (
                  <TableRow><TableCell colSpan={7} className="py-8 text-center text-muted-foreground">No dish recipes configured yet.</TableCell></TableRow>
                ) : dishRecipes.map((r) => {
                  const pct = r.sellingPriceMinor > 0 ? Math.round((r.totalCostMinor * 1000) / r.sellingPriceMinor) / 10 : 0;
                  return (
                    <TableRow key={r.id}>
                      <TableCell className="font-medium">{r.targetName}</TableCell>
                      <TableCell>{formatQty(r.yieldQtyTh, r.yieldUnitCode)}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">{r.lines.map((l) => `${l.itemName} (${formatQty(l.inputQtyTh, l.unitCode)})`).join(', ')}</TableCell>
                      <TableCell>{formatINR(r.totalCostMinor)}</TableCell>
                      <TableCell>{formatINR(r.sellingPriceMinor)}</TableCell>
                      <TableCell><Badge variant={pct > 38 ? 'destructive' : 'secondary'}>{r.sellingPriceMinor > 0 ? `${pct}%` : '—'}</Badge></TableCell>
                      <TableCell className="text-right">
                        <Button variant="ghost" size="sm" className="text-destructive" onClick={() => startTransition(async () => { const res = await deleteRecipeAction({ outletId, id: r.id }); if (!res.ok) return void toast.error(res.error); router.refresh(); })}>Delete</Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>

        <TabsContent value="sub">
          <Card><CardContent className="pt-4">
            <Table>
              <TableHeader><TableRow><TableHead>Semi-Finished Item</TableHead><TableHead>Yield</TableHead><TableHead>Inputs</TableHead><TableHead>Batch Cost</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
              <TableBody>
                {subRecipes.length === 0 ? (
                  <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No sub-recipes yet. Create one for gravies, doughs, or marinades.</TableCell></TableRow>
                ) : subRecipes.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="font-medium">{r.targetName}</TableCell>
                    <TableCell>{formatQty(r.yieldQtyTh, r.yieldUnitCode)}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{r.lines.map((l) => `${l.itemName} (${formatQty(l.inputQtyTh, l.unitCode)})`).join(', ')}</TableCell>
                    <TableCell>{formatINR(r.totalCostMinor)}</TableCell>
                    <TableCell className="text-right">
                      <Button variant="outline" size="sm" onClick={() => { setProdItemId(r.targetId); setProdUnit(r.yieldUnitCode); setProdQty(String(r.yieldQtyTh / 1000)); setProdOpen(true); }}>Produce</Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>

        <TabsContent value="batches">
          <Card><CardContent className="pt-4">
            <Table>
              <TableHeader><TableRow><TableHead>Batch #</TableHead><TableHead>Item</TableHead><TableHead>Output</TableHead><TableHead>Total Cost</TableHead><TableHead>By</TableHead><TableHead>Date</TableHead></TableRow></TableHeader>
              <TableBody>
                {batches.length === 0 ? (
                  <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground">No production batches posted yet.</TableCell></TableRow>
                ) : batches.map((b) => (
                  <TableRow key={b.id}>
                    <TableCell className="font-mono text-xs">{b.batchNumber}</TableCell>
                    <TableCell className="font-medium">{b.itemName}</TableCell>
                    <TableCell>{formatQty(b.outputQtyTh, b.outputUnitCode)}</TableCell>
                    <TableCell>{formatINR(b.totalCostMinor)}</TableCell>
                    <TableCell className="text-xs">{b.producedBy}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{formatISTDateTime(b.createdAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>
      </Tabs>

      <Dialog open={dlgOpen} onOpenChange={setDlgOpen}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader><DialogTitle>{targetType === 'MENU_ITEM' ? 'Save Dish Recipe' : 'Save Sub-Recipe (Semi-Finished)'}</DialogTitle></DialogHeader>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1 sm:col-span-2">
              <Label>{targetType === 'MENU_ITEM' ? 'Menu Dish' : 'Semi-Finished Raw Material'}</Label>
              <Select value={targetId} onValueChange={setTargetId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {targetType === 'MENU_ITEM'
                    ? dishes.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)
                    : invItems.map((i) => <SelectItem key={i.id} value={i.id}>{i.name} ({i.itemClass})</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1"><Label>Yield Qty</Label><Input type="number" step="0.01" value={yieldQty} onChange={(e) => setYieldQty(e.target.value)} /></div>
            <div className="space-y-1"><Label>Yield Unit</Label><Input value={yieldUnitCode} onChange={(e) => setYieldUnitCode(e.target.value)} /></div>
          </div>

          <div className="space-y-2 rounded-md border p-3">
            <div className="flex items-center justify-between">
              <Label>Ingredients</Label>
              <Button type="button" variant="outline" size="sm" onClick={() => { const f = invItems[0]; if (f) setLines((p) => [...p, { inventoryItemId: f.id, unitCode: f.baseUnitCode, qty: '1', yieldLossPct: '0' }]); }}>+ Add Ingredient</Button>
            </div>
            {lines.map((ln, idx) => {
              const selItem = invItems.find((i) => i.id === ln.inventoryItemId);
              return (
                <div key={idx} className="grid grid-cols-12 items-center gap-2">
                  <div className="col-span-5">
                    <Select value={ln.inventoryItemId} onValueChange={(v) => { const it = invItems.find((i) => i.id === v); setLines((p) => p.map((r, i) => i === idx ? { ...r, inventoryItemId: v, unitCode: it?.baseUnitCode ?? 'g' } : r)); }}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>{invItems.map((i) => <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <Input className="col-span-2" type="number" step="0.01" placeholder="Qty" value={ln.qty} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, qty: e.target.value } : r))} />
                  <div className="col-span-2">
                    <Select value={ln.unitCode} onValueChange={(v) => setLines((p) => p.map((r, i) => i === idx ? { ...r, unitCode: v } : r))}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>{(selItem?.units ?? ['g']).map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <Input className="col-span-2" type="number" placeholder="Loss%" value={ln.yieldLossPct} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, yieldLossPct: e.target.value } : r))} />
                  <Button type="button" variant="ghost" size="sm" className="col-span-1 text-destructive" onClick={() => setLines((p) => p.filter((_, i) => i !== idx))}>×</Button>
                </div>
              );
            })}
          </div>
          <div className="space-y-1"><Label>Prep Instructions</Label><Textarea rows={2} value={instructions} onChange={(e) => setInstructions(e.target.value)} /></div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDlgOpen(false)}>Cancel</Button>
            <Button disabled={isPending || !targetId || lines.length === 0} onClick={saveRecipe}>Save Recipe</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={prodOpen} onOpenChange={setProdOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Log Production Batch</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label>Semi-Finished Item</Label>
              <Select value={prodItemId} onValueChange={(v) => { const it = invItems.find((i) => i.id === v); setProdItemId(v); setProdUnit(it?.baseUnitCode ?? 'g'); }}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{invItems.map((i) => <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1"><Label>Output Qty</Label><Input type="number" step="0.01" value={prodQty} onChange={(e) => setProdQty(e.target.value)} /></div>
              <div className="space-y-1"><Label>Unit</Label><Input value={prodUnit} onChange={(e) => setProdUnit(e.target.value)} /></div>
            </div>
            <div className="space-y-1"><Label>Expiry Date (optional)</Label><Input type="date" value={prodExpiry} onChange={(e) => setProdExpiry(e.target.value)} /></div>
            <div className="space-y-1"><Label>Notes</Label><Input value={prodNotes} onChange={(e) => setProdNotes(e.target.value)} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setProdOpen(false)}>Cancel</Button>
            <Button disabled={isPending || !prodItemId} onClick={() => startTransition(async () => {
              const res = await createProductionBatchAction({ outletId, inventoryItemId: prodItemId, outputQty: Number(prodQty) || 1, outputUnitCode: prodUnit, expiryDate: prodExpiry || null, notes: prodNotes });
              if (!res.ok) return void toast.error(res.error);
              toast.success(res.message ?? 'Batch posted.');
              setProdOpen(false);
              router.refresh();
            })}>Post Batch</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
