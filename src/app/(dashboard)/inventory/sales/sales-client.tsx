'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { createRawMaterialSaleAction, createRawMaterialSaleReturnAction } from '@/app/actions/inventory-movement-actions';
import { formatINR, formatISTDateTime } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export function SalesClient({
  outletId,
  enabled,
  items,
  buyers,
  sales,
  returns,
}: {
  outletId: string;
  enabled: boolean;
  items: Array<{ id: string; name: string; baseUnitCode: string; gstPct: number }>;
  buyers: Array<{ id: string; name: string; gstin: string }>;
  sales: Array<{ id: string; invoiceNumber: string; buyerName: string; totalMinor: number; paymentStatus: string; createdAt: string }>;
  returns: Array<{ id: string; returnNumber: string; restockMode: string; reason: string; totalMinor: number; createdAt: string }>;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [saleOpen, setSaleOpen] = useState(false);
  const [retOpen, setRetOpen] = useState(false);
  const [buyerName, setBuyerName] = useState('');
  const [buyerId, setBuyerId] = useState('NONE');
  const [reason, setReason] = useState('');
  const [restockMode, setRestockMode] = useState<'RESTOCK' | 'WASTE'>('RESTOCK');
  const [lines, setLines] = useState<Array<{ inventoryItemId: string; unitCode: string; qty: string; unitPriceRupees: string; taxPct: string }>>([]);

  function openSale() {
    const f = items[0];
    setBuyerName('');
    setBuyerId('NONE');
    setLines(f ? [{ inventoryItemId: f.id, unitCode: f.baseUnitCode, qty: '1', unitPriceRupees: '0', taxPct: String(f.gstPct) }] : []);
    setSaleOpen(true);
  }
  function openRet() {
    const f = items[0];
    setReason('');
    setLines(f ? [{ inventoryItemId: f.id, unitCode: f.baseUnitCode, qty: '1', unitPriceRupees: '0', taxPct: String(f.gstPct) }] : []);
    setRetOpen(true);
  }

  return (
    <div className="space-y-4">
      {!enabled && (
        <Card className="border-amber-500/40">
          <CardHeader className="flex flex-row items-center justify-between gap-4 py-3">
            <div>
              <CardTitle className="text-sm">Raw Material Sales Disabled</CardTitle>
              <CardDescription className="text-xs">Enable &ldquo;Allow Raw Material Sales&rdquo; inside Inventory Settings (Indents &amp; Transfers tab) to post invoices.</CardDescription>
            </div>
            <Button asChild size="sm" variant="outline"><Link href="/inventory/settings">Open Settings</Link></Button>
          </CardHeader>
        </Card>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="sm" onClick={openRet}>+ Sales Return</Button>
        <Button size="sm" disabled={!enabled} onClick={openSale}>+ New RM Sale</Button>
      </div>
      <Tabs defaultValue="sales" className="space-y-4">
        <TabsList>
          <TabsTrigger value="sales">Sales ({sales.length})</TabsTrigger>
          <TabsTrigger value="returns">Returns ({returns.length})</TabsTrigger>
        </TabsList>
        <TabsContent value="sales">
          <Card><CardContent className="pt-4">
            <Table>
              <TableHeader><TableRow><TableHead>Invoice #</TableHead><TableHead>Buyer</TableHead><TableHead>Total</TableHead><TableHead>Payment</TableHead><TableHead>Date</TableHead></TableRow></TableHeader>
              <TableBody>
                {sales.length === 0 ? <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No raw material sales yet.</TableCell></TableRow>
                  : sales.map((s) => (
                    <TableRow key={s.id}><TableCell className="font-mono text-xs">{s.invoiceNumber}</TableCell><TableCell className="font-medium">{s.buyerName}</TableCell><TableCell>{formatINR(s.totalMinor)}</TableCell><TableCell><Badge variant="outline">{s.paymentStatus}</Badge></TableCell><TableCell className="text-xs text-muted-foreground">{formatISTDateTime(s.createdAt)}</TableCell></TableRow>
                  ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>
        <TabsContent value="returns">
          <Card><CardContent className="pt-4">
            <Table>
              <TableHeader><TableRow><TableHead>Return #</TableHead><TableHead>Mode</TableHead><TableHead>Reason</TableHead><TableHead>Total</TableHead><TableHead>Date</TableHead></TableRow></TableHeader>
              <TableBody>
                {returns.length === 0 ? <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No sales returns yet.</TableCell></TableRow>
                  : returns.map((r) => (
                    <TableRow key={r.id}><TableCell className="font-mono text-xs">{r.returnNumber}</TableCell><TableCell><Badge variant="outline">{r.restockMode}</Badge></TableCell><TableCell className="text-xs">{r.reason}</TableCell><TableCell>{formatINR(r.totalMinor)}</TableCell><TableCell className="text-xs text-muted-foreground">{formatISTDateTime(r.createdAt)}</TableCell></TableRow>
                  ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>
      </Tabs>

      <Dialog open={saleOpen} onOpenChange={setSaleOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader><DialogTitle>Create Raw Material Sale Invoice</DialogTitle></DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label>Registered Party</Label><Select value={buyerId} onValueChange={(v) => { setBuyerId(v); const b = buyers.find((x) => x.id === v); if (b) setBuyerName(b.name); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="NONE">Walk-in / Custom Buyer</SelectItem>{buyers.map((b) => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}</SelectContent></Select></div>
            <div className="space-y-1"><Label>Buyer Name *</Label><Input value={buyerName} onChange={(e) => setBuyerName(e.target.value)} /></div>
          </div>
          <div className="space-y-2 rounded-md border p-3">
            <div className="flex justify-between"><Label>Items</Label><Button type="button" variant="outline" size="sm" onClick={() => { const f = items[0]; if (f) setLines((p) => [...p, { inventoryItemId: f.id, unitCode: f.baseUnitCode, qty: '1', unitPriceRupees: '0', taxPct: String(f.gstPct) }]); }}>+ Add</Button></div>
            {lines.map((ln, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2">
                <div className="col-span-4"><Select value={ln.inventoryItemId} onValueChange={(v) => { const it = items.find((i) => i.id === v); setLines((p) => p.map((r, i) => i === idx ? { ...r, inventoryItemId: v, unitCode: it?.baseUnitCode ?? 'g', taxPct: String(it?.gstPct ?? 0) } : r)); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{items.map((i) => <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>)}</SelectContent></Select></div>
                <Input className="col-span-2" type="number" value={ln.qty} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, qty: e.target.value } : r))} />
                <Input className="col-span-2" value={ln.unitCode} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, unitCode: e.target.value } : r))} />
                <Input className="col-span-2" type="number" placeholder="₹/unit" value={ln.unitPriceRupees} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, unitPriceRupees: e.target.value } : r))} />
                <Input className="col-span-1" type="number" placeholder="GST%" value={ln.taxPct} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, taxPct: e.target.value } : r))} />
                <Button type="button" variant="ghost" size="sm" className="col-span-1 text-destructive" onClick={() => setLines((p) => p.filter((_, i) => i !== idx))}>×</Button>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaleOpen(false)}>Cancel</Button>
            <Button disabled={isPending || !buyerName.trim()} onClick={() => startTransition(async () => {
              const res = await createRawMaterialSaleAction({ outletId, buyerId: buyerId === 'NONE' ? null : buyerId, buyerName, paidRupees: 0, notes: '', items: lines.map((l) => ({ inventoryItemId: l.inventoryItemId, unitCode: l.unitCode, qty: Number(l.qty), unitPriceRupees: Number(l.unitPriceRupees) || 0, taxPct: Number(l.taxPct) || 0 })) });
              if (!res.ok) return void toast.error(res.error);
              toast.success(res.message ?? 'Posted.');
              setSaleOpen(false);
              router.refresh();
            })}>Post Invoice</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={retOpen} onOpenChange={setRetOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader><DialogTitle>Post Raw Material Sales Return</DialogTitle></DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label>Disposition</Label><Select value={restockMode} onValueChange={(v) => setRestockMode(v as 'RESTOCK' | 'WASTE')}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="RESTOCK">Restock to Inventory</SelectItem><SelectItem value="WASTE">Write Off as Waste</SelectItem></SelectContent></Select></div>
            <div className="space-y-1"><Label>Reason *</Label><Input value={reason} onChange={(e) => setReason(e.target.value)} /></div>
          </div>
          <div className="space-y-2 rounded-md border p-3">
            {lines.map((ln, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2">
                <div className="col-span-5"><Select value={ln.inventoryItemId} onValueChange={(v) => { const it = items.find((i) => i.id === v); setLines((p) => p.map((r, i) => i === idx ? { ...r, inventoryItemId: v, unitCode: it?.baseUnitCode ?? 'g' } : r)); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{items.map((i) => <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>)}</SelectContent></Select></div>
                <Input className="col-span-3" type="number" value={ln.qty} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, qty: e.target.value } : r))} />
                <Input className="col-span-2" value={ln.unitCode} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, unitCode: e.target.value } : r))} />
                <Input className="col-span-2" type="number" placeholder="₹" value={ln.unitPriceRupees} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, unitPriceRupees: e.target.value } : r))} />
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRetOpen(false)}>Cancel</Button>
            <Button disabled={isPending || !reason.trim()} onClick={() => startTransition(async () => {
              const res = await createRawMaterialSaleReturnAction({ outletId, restockMode, reason, items: lines.map((l) => ({ inventoryItemId: l.inventoryItemId, unitCode: l.unitCode, qty: Number(l.qty), unitPriceRupees: Number(l.unitPriceRupees) || 0, taxPct: Number(l.taxPct) || 0 })) });
              if (!res.ok) return void toast.error(res.error);
              toast.success(res.message ?? 'Posted.');
              setRetOpen(false);
              router.refresh();
            })}>Post Return</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
