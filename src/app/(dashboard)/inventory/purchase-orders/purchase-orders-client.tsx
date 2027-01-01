'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { createPurchaseOrderAction, updatePoStatusAction } from '@/app/actions/inventory-procurement-actions';
import { formatINR, formatISTDateTime } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function PurchaseOrdersClient({
  outletId,
  vendors,
  items,
  orders,
}: {
  outletId: string;
  vendors: Array<{ id: string; name: string }>;
  items: Array<{ id: string; name: string; baseUnitCode: string; gstPct: number }>;
  orders: Array<{ id: string; poNumber: string; supplierName: string; status: string; expectedDate: string | null; totalMinor: number; createdByName: string; createdAt: string }>;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [supplierId, setSupplierId] = useState(vendors[0]?.id ?? '');
  const [expectedDate, setExpectedDate] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Array<{ inventoryItemId: string; unitCode: string; qty: string; unitCostRupees: string; taxPct: string }>>([]);

  function openNew() {
    const f = items[0];
    setSupplierId(vendors[0]?.id ?? '');
    setLines(f ? [{ inventoryItemId: f.id, unitCode: f.baseUnitCode, qty: '1', unitCostRupees: '0', taxPct: String(f.gstPct) }] : []);
    setOpen(true);
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="sm" onClick={() => window.print()}>Print List</Button>
        <Button size="sm" onClick={openNew}>+ Create PO</Button>
      </div>
      <Card><CardContent className="pt-4">
        <Table>
          <TableHeader><TableRow><TableHead>PO #</TableHead><TableHead>Supplier</TableHead><TableHead>Expected</TableHead><TableHead>Total</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
          <TableBody>
            {orders.length === 0 ? <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground">No purchase orders created yet.</TableCell></TableRow>
              : orders.map((po) => (
                <TableRow key={po.id}>
                  <TableCell className="font-mono text-xs">{po.poNumber}</TableCell>
                  <TableCell className="font-medium">{po.supplierName}</TableCell>
                  <TableCell className="text-xs">{po.expectedDate || formatISTDateTime(po.createdAt)}</TableCell>
                  <TableCell>{formatINR(po.totalMinor)}</TableCell>
                  <TableCell><Badge variant={po.status === 'RECEIVED' ? 'default' : 'secondary'}>{po.status}</Badge></TableCell>
                  <TableCell className="space-x-1 text-right">
                    {po.status === 'DRAFT' && (
                      <Button variant="outline" size="sm" onClick={() => startTransition(async () => { const res = await updatePoStatusAction({ outletId, id: po.id, status: 'APPROVED' }); if (!res.ok) return void toast.error(res.error); router.refresh(); })}>Approve</Button>
                    )}
                    {po.status === 'APPROVED' && (
                      <Button variant="outline" size="sm" onClick={() => startTransition(async () => { const res = await updatePoStatusAction({ outletId, id: po.id, status: 'SENT' }); if (!res.ok) return void toast.error(res.error); router.refresh(); })}>Mark Sent</Button>
                    )}
                    {(po.status === 'APPROVED' || po.status === 'SENT' || po.status === 'PARTIAL') && (
                      <Button asChild size="sm"><Link href={`/inventory/purchases?po=${po.id}`}>Receive GRN</Link></Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </CardContent></Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader><DialogTitle>Create Purchase Order</DialogTitle></DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label>Supplier</Label><Select value={supplierId} onValueChange={setSupplierId}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{vendors.map((v) => <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>)}</SelectContent></Select></div>
            <div className="space-y-1"><Label>Expected Date</Label><Input type="date" value={expectedDate} onChange={(e) => setExpectedDate(e.target.value)} /></div>
          </div>
          <div className="space-y-2 rounded-md border p-3">
            <div className="flex justify-between"><Label>Line Items</Label><Button type="button" variant="outline" size="sm" onClick={() => { const f = items[0]; if (f) setLines((p) => [...p, { inventoryItemId: f.id, unitCode: f.baseUnitCode, qty: '1', unitCostRupees: '0', taxPct: String(f.gstPct) }]); }}>+ Add</Button></div>
            {lines.map((ln, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2">
                <div className="col-span-4"><Select value={ln.inventoryItemId} onValueChange={(v) => { const it = items.find((i) => i.id === v); setLines((p) => p.map((r, i) => i === idx ? { ...r, inventoryItemId: v, unitCode: it?.baseUnitCode ?? 'g', taxPct: String(it?.gstPct ?? 0) } : r)); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{items.map((i) => <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>)}</SelectContent></Select></div>
                <Input className="col-span-2" type="number" placeholder="Qty" value={ln.qty} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, qty: e.target.value } : r))} />
                <Input className="col-span-2" placeholder="Unit" value={ln.unitCode} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, unitCode: e.target.value } : r))} />
                <Input className="col-span-2" type="number" placeholder="₹/unit" value={ln.unitCostRupees} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, unitCostRupees: e.target.value } : r))} />
                <Input className="col-span-1" type="number" placeholder="GST%" value={ln.taxPct} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, taxPct: e.target.value } : r))} />
                <Button type="button" variant="ghost" size="sm" className="col-span-1 text-destructive" onClick={() => setLines((p) => p.filter((_, i) => i !== idx))}>×</Button>
              </div>
            ))}
          </div>
          <Input placeholder="Notes / delivery instructions" value={notes} onChange={(e) => setNotes(e.target.value)} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={isPending || !supplierId || lines.length === 0} onClick={() => startTransition(async () => {
              const res = await createPurchaseOrderAction({ outletId, supplierId, expectedDate: expectedDate || null, notes, items: lines.map((l) => ({ inventoryItemId: l.inventoryItemId, unitCode: l.unitCode, qty: Number(l.qty), unitCostRupees: Number(l.unitCostRupees) || 0, taxPct: Number(l.taxPct) || 0 })) });
              if (!res.ok) return void toast.error(res.error);
              toast.success(res.message ?? 'Created.');
              setOpen(false);
              router.refresh();
            })}>Create PO</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
