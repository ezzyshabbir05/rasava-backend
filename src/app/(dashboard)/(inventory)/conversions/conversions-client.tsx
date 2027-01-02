'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { createStockConversionAction } from '@/app/actions/inventory-master-actions';
import { formatINR, formatISTDateTime } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

interface ItemOpt { id: string; name: string; baseUnitCode: string; units: string[]; }
interface ConvRow {
  id: string;
  conversionNumber: string;
  conversionType: string;
  totalInputCostMinor: number;
  yieldLossBps: number;
  notes: string;
  createdBy: string;
  createdAt: string;
  inputs: string[];
  outputs: string[];
}

export function ConversionsClient({ outletId, items, conversions }: { outletId: string; items: ItemOpt[]; conversions: ConvRow[] }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [convType, setConvType] = useState<'UNIT_REPACK' | 'YIELD_PROCESS'>('UNIT_REPACK');
  const [notes, setNotes] = useState('');
  const [inputs, setInputs] = useState<Array<{ inventoryItemId: string; unitCode: string; qty: string }>>([]);
  const [outputs, setOutputs] = useState<Array<{ inventoryItemId: string; unitCode: string; qty: string; costSharePct: string }>>([]);

  function openNew() {
    const f = items[0];
    setInputs(f ? [{ inventoryItemId: f.id, unitCode: f.baseUnitCode, qty: '1' }] : []);
    setOutputs(f ? [{ inventoryItemId: f.id, unitCode: f.baseUnitCode, qty: '1', costSharePct: '100' }] : []);
    setNotes('');
    setOpen(true);
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end"><Button size="sm" onClick={openNew}>+ New Conversion</Button></div>
      <Card><CardContent className="pt-4">
        <Table>
          <TableHeader><TableRow><TableHead>Conv #</TableHead><TableHead>Mode</TableHead><TableHead>Inputs</TableHead><TableHead>Outputs</TableHead><TableHead>Loss %</TableHead><TableHead>Cost Reallocated</TableHead><TableHead>Date</TableHead></TableRow></TableHeader>
          <TableBody>
            {conversions.length === 0 ? (
              <TableRow><TableCell colSpan={7} className="py-8 text-center text-muted-foreground">No stock conversions logged yet.</TableCell></TableRow>
            ) : conversions.map((c) => (
              <TableRow key={c.id}>
                <TableCell className="font-mono text-xs">{c.conversionNumber}</TableCell>
                <TableCell><Badge variant="outline">{c.conversionType}</Badge></TableCell>
                <TableCell className="text-xs">{c.inputs.join(', ')}</TableCell>
                <TableCell className="text-xs">{c.outputs.join(', ')}</TableCell>
                <TableCell>{(c.yieldLossBps / 100).toFixed(1)}%</TableCell>
                <TableCell>{formatINR(c.totalInputCostMinor)}</TableCell>
                <TableCell className="text-xs text-muted-foreground">{formatISTDateTime(c.createdAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent></Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader><DialogTitle>Create Stock Conversion</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <Label>Mode</Label>
                <Select value={convType} onValueChange={(v) => setConvType(v as 'UNIT_REPACK' | 'YIELD_PROCESS')}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="UNIT_REPACK">Bulk ↔ Consumption Repack</SelectItem>
                    <SelectItem value="YIELD_PROCESS">Raw → Prepped Yield Process</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1"><Label>Notes</Label><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
            </div>
            <div className="space-y-2 rounded-md border p-3">
              <div className="flex justify-between"><Label>Inputs (Deducted)</Label><Button type="button" variant="outline" size="sm" onClick={() => { const f = items[0]; if (f) setInputs((p) => [...p, { inventoryItemId: f.id, unitCode: f.baseUnitCode, qty: '1' }]); }}>+ Add</Button></div>
              {inputs.map((ln, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2">
                  <div className="col-span-6"><Select value={ln.inventoryItemId} onValueChange={(v) => { const it = items.find((i) => i.id === v); setInputs((p) => p.map((r, i) => i === idx ? { ...r, inventoryItemId: v, unitCode: it?.baseUnitCode ?? 'g' } : r)); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{items.map((i) => <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>)}</SelectContent></Select></div>
                  <Input className="col-span-3" type="number" step="0.01" value={ln.qty} onChange={(e) => setInputs((p) => p.map((r, i) => i === idx ? { ...r, qty: e.target.value } : r))} />
                  <Input className="col-span-2" value={ln.unitCode} onChange={(e) => setInputs((p) => p.map((r, i) => i === idx ? { ...r, unitCode: e.target.value } : r))} />
                  <Button type="button" variant="ghost" size="sm" className="col-span-1 text-destructive" onClick={() => setInputs((p) => p.filter((_, i) => i !== idx))}>×</Button>
                </div>
              ))}
            </div>
            <div className="space-y-2 rounded-md border p-3">
              <div className="flex justify-between"><Label>Outputs (Added with Cost Share %)</Label><Button type="button" variant="outline" size="sm" onClick={() => { const f = items[0]; if (f) setOutputs((p) => [...p, { inventoryItemId: f.id, unitCode: f.baseUnitCode, qty: '1', costSharePct: '100' }]); }}>+ Add</Button></div>
              {outputs.map((ln, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2">
                  <div className="col-span-5"><Select value={ln.inventoryItemId} onValueChange={(v) => { const it = items.find((i) => i.id === v); setOutputs((p) => p.map((r, i) => i === idx ? { ...r, inventoryItemId: v, unitCode: it?.baseUnitCode ?? 'g' } : r)); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{items.map((i) => <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>)}</SelectContent></Select></div>
                  <Input className="col-span-2" type="number" step="0.01" placeholder="Qty" value={ln.qty} onChange={(e) => setOutputs((p) => p.map((r, i) => i === idx ? { ...r, qty: e.target.value } : r))} />
                  <Input className="col-span-2" placeholder="Unit" value={ln.unitCode} onChange={(e) => setOutputs((p) => p.map((r, i) => i === idx ? { ...r, unitCode: e.target.value } : r))} />
                  <Input className="col-span-2" type="number" placeholder="%" value={ln.costSharePct} onChange={(e) => setOutputs((p) => p.map((r, i) => i === idx ? { ...r, costSharePct: e.target.value } : r))} />
                  <Button type="button" variant="ghost" size="sm" className="col-span-1 text-destructive" onClick={() => setOutputs((p) => p.filter((_, i) => i !== idx))}>×</Button>
                </div>
              ))}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={isPending || inputs.length === 0 || outputs.length === 0} onClick={() => startTransition(async () => {
              const res = await createStockConversionAction({
                outletId,
                conversionType: convType,
                notes,
                inputs: inputs.map((l) => ({ inventoryItemId: l.inventoryItemId, unitCode: l.unitCode, qty: Number(l.qty) })),
                outputs: outputs.map((l) => ({ inventoryItemId: l.inventoryItemId, unitCode: l.unitCode, qty: Number(l.qty), costSharePct: Number(l.costSharePct) || 0 })),
              });
              if (!res.ok) return void toast.error(res.error);
              toast.success(res.message ?? 'Posted.');
              setOpen(false);
              router.refresh();
            })}>Post Conversion</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
