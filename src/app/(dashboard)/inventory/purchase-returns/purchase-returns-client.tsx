'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { createPurchaseReturnAction } from '@/app/actions/inventory-procurement-actions';
import { formatINR, formatISTDateTime } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function PurchaseReturnsClient({
  outletId,
  vendors,
  items,
  returns,
}: {
  outletId: string;
  vendors: Array<{ id: string; name: string }>;
  items: Array<{ id: string; name: string; baseUnitCode: string; gstPct: number }>;
  returns: Array<{ id: string; returnNumber: string; supplierName: string; reason: string; totalMinor: number; status: string; createdAt: string }>;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [supplierId, setSupplierId] = useState(vendors[0]?.id ?? '');
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<Array<{ inventoryItemId: string; unitCode: string; qty: string; unitCostRupees: string; taxPct: string }>>([]);

  function openNew() {
    const f = items[0];
    setSupplierId(vendors[0]?.id ?? '');
    setReason('');
    setLines(f ? [{ inventoryItemId: f.id, unitCode: f.baseUnitCode, qty: '1', unitCostRupees: '0', taxPct: String(f.gstPct) }] : []);
    setOpen(true);
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end"><Button size="sm" onClick={openNew}>+ New Purchase Return</Button></div>
      <Card><CardContent className="pt-4">
        <Table>
          <TableHeader><TableRow><TableHead>Debit Note #</TableHead><TableHead>Supplier</TableHead><TableHead>Reason</TableHead><TableHead>Total</TableHead><TableHead>Status</TableHead><TableHead>Date</TableHead></TableRow></TableHeader>
          <TableBody>
            {returns.length === 0 ? <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground">No purchase returns issued yet.</TableCell></TableRow>
              : returns.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-mono text-xs">{r.returnNumber}</TableCell>
                  <TableCell className="font-medium">{r.supplierName}</TableCell>
                  <TableCell className="text-xs">{r.reason}</TableCell>
                  <TableCell>{formatINR(r.totalMinor)}</TableCell>
                  <TableCell><Badge variant="outline">{r.status}</Badge></TableCell>
                  <TableCell className="text-xs text-muted-foreground">{formatISTDateTime(r.createdAt)}</TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </CardContent></Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader><DialogTitle>Create Purchase Return (Debit Note)</DialogTitle></DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label>Supplier</Label><Select value={supplierId} onValueChange={setSupplierId}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{vendors.map((v) => <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>)}</SelectContent></Select></div>
            <div className="space-y-1"><Label>Reason *</Label><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Damaged packaging" /></div>
          </div>
          <div className="space-y-2 rounded-md border p-3">
            <div className="flex justify-between"><Label>Returned Items</Label><Button type="button" variant="outline" size="sm" onClick={() => { const f = items[0]; if (f) setLines((p) => [...p, { inventoryItemId: f.id, unitCode: f.baseUnitCode, qty: '1', unitCostRupees: '0', taxPct: String(f.gstPct) }]); }}>+ Add</Button></div>
            {lines.map((ln, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2">
                <div className="col-span-4"><Select value={ln.inventoryItemId} onValueChange={(v) => { const it = items.find((i) => i.id === v); setLines((p) => p.map((r, i) => i === idx ? { ...r, inventoryItemId: v, unitCode: it?.baseUnitCode ?? 'g', taxPct: String(it?.gstPct ?? 0) } : r)); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{items.map((i) => <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>)}</SelectContent></Select></div>
                <Input className="col-span-2" type="number" value={ln.qty} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, qty: e.target.value } : r))} />
                <Input className="col-span-2" value={ln.unitCode} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, unitCode: e.target.value } : r))} />
                <Input className="col-span-2" type="number" placeholder="₹/unit" value={ln.unitCostRupees} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, unitCostRupees: e.target.value } : r))} />
                <Input className="col-span-1" type="number" placeholder="GST%" value={ln.taxPct} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, taxPct: e.target.value } : r))} />
                <Button type="button" variant="ghost" size="sm" className="col-span-1 text-destructive" onClick={() => setLines((p) => p.filter((_, i) => i !== idx))}>×</Button>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={isPending || !supplierId || !reason.trim()} onClick={() => startTransition(async () => {
              const res = await createPurchaseReturnAction({ outletId, supplierId, reason, items: lines.map((l) => ({ inventoryItemId: l.inventoryItemId, unitCode: l.unitCode, qty: Number(l.qty), unitCostRupees: Number(l.unitCostRupees) || 0, taxPct: Number(l.taxPct) || 0 })) });
              if (!res.ok) return void toast.error(res.error);
              toast.success(res.message ?? 'Posted.');
              setOpen(false);
              router.refresh();
            })}>Post Return</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
