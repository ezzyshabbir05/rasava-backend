'use client';

import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { createGrnAction } from '@/app/actions/inventory-procurement-actions';
import { formatINR, formatISTDateTime } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

interface OpenPo {
  id: string;
  poNumber: string;
  supplierId: string;
  lines: Array<{ poItemId: string; inventoryItemId: string; unitCode: string; remainingQty: number; unitCostRupees: number; taxPct: number }>;
}

export function PurchasesClient({
  outletId,
  initialPoId,
  vendors,
  items,
  openPos,
  grns,
}: {
  outletId: string;
  initialPoId: string | null;
  vendors: Array<{ id: string; name: string }>;
  items: Array<{ id: string; name: string; baseUnitCode: string; gstPct: number }>;
  openPos: OpenPo[];
  grns: Array<{ id: string; grnNumber: string; supplierName: string; invoiceRef: string; isDirectPurchase: boolean; paymentStatus: string; totalMinor: number; paidMinor: number; receivedAt: string }>;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [poId, setPoId] = useState('DIRECT');
  const [supplierId, setSupplierId] = useState(vendors[0]?.id ?? 'NONE');
  const [invoiceRef, setInvoiceRef] = useState('');
  const [freight, setFreight] = useState('0');
  const [paid, setPaid] = useState('0');
  const [paymentMode, setPaymentMode] = useState('CREDIT');
  const [lines, setLines] = useState<Array<{ poItemId?: string | null; inventoryItemId: string; unitCode: string; qty: string; unitCostRupees: string; taxPct: string; expiryDate: string }>>([]);

  useEffect(() => {
    if (initialPoId) {
      const po = openPos.find((p) => p.id === initialPoId);
      if (po) {
        setPoId(po.id);
        setSupplierId(po.supplierId);
        setLines(po.lines.filter((l) => l.remainingQty > 0).map((l) => ({ poItemId: l.poItemId, inventoryItemId: l.inventoryItemId, unitCode: l.unitCode, qty: String(l.remainingQty), unitCostRupees: String(l.unitCostRupees), taxPct: String(l.taxPct), expiryDate: '' })));
        setOpen(true);
      }
    }
  }, [initialPoId, openPos]);

  function openNewDirect() {
    const f = items[0];
    setPoId('DIRECT');
    setSupplierId(vendors[0]?.id ?? 'NONE');
    setInvoiceRef('');
    setFreight('0');
    setPaid('0');
    setPaymentMode('CREDIT');
    setLines(f ? [{ inventoryItemId: f.id, unitCode: f.baseUnitCode, qty: '1', unitCostRupees: '0', taxPct: String(f.gstPct), expiryDate: '' }] : []);
    setOpen(true);
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end"><Button size="sm" onClick={openNewDirect}>+ Receive GRN / Purchase</Button></div>
      <Card><CardContent className="pt-4">
        <Table>
          <TableHeader><TableRow><TableHead>GRN #</TableHead><TableHead>Supplier</TableHead><TableHead>Invoice Ref</TableHead><TableHead>Total</TableHead><TableHead>Paid</TableHead><TableHead>Payment</TableHead><TableHead>Received</TableHead></TableRow></TableHeader>
          <TableBody>
            {grns.length === 0 ? <TableRow><TableCell colSpan={7} className="py-8 text-center text-muted-foreground">No purchases/GRNs posted yet.</TableCell></TableRow>
              : grns.map((g) => (
                <TableRow key={g.id}>
                  <TableCell className="font-mono text-xs">{g.grnNumber}</TableCell>
                  <TableCell className="font-medium">{g.supplierName}</TableCell>
                  <TableCell className="text-xs">{g.invoiceRef || (g.isDirectPurchase ? 'Direct' : '—')}</TableCell>
                  <TableCell>{formatINR(g.totalMinor)}</TableCell>
                  <TableCell>{formatINR(g.paidMinor)}</TableCell>
                  <TableCell><Badge variant={g.paymentStatus === 'PAID' ? 'default' : 'secondary'}>{g.paymentStatus}</Badge></TableCell>
                  <TableCell className="text-xs text-muted-foreground">{formatISTDateTime(g.receivedAt)}</TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </CardContent></Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          <DialogHeader><DialogTitle>Post GRN / Purchase Entry</DialogTitle></DialogHeader>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label>Against PO</Label>
              <Select value={poId} onValueChange={(v) => {
                setPoId(v);
                if (v !== 'DIRECT') {
                  const po = openPos.find((p) => p.id === v);
                  if (po) {
                    setSupplierId(po.supplierId);
                    setLines(
                      po.lines
                        .filter((l) => l.remainingQty > 0)
                        .map((l) => ({
                          poItemId: l.poItemId,
                          inventoryItemId: l.inventoryItemId,
                          unitCode: l.unitCode,
                          qty: String(l.remainingQty),
                          unitCostRupees: String(l.unitCostRupees),
                          taxPct: String(l.taxPct),
                          expiryDate: '',
                        })),
                    );
                  }
                }
              }}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="DIRECT">Direct Purchase (No PO)</SelectItem>
                  {openPos.map((p) => <SelectItem key={p.id} value={p.id}>{p.poNumber}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1"><Label>Supplier</Label><Select value={supplierId} onValueChange={setSupplierId}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="NONE">Cash Vendor</SelectItem>{vendors.map((v) => <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>)}</SelectContent></Select></div>
            <div className="space-y-1"><Label>Supplier Invoice #</Label><Input value={invoiceRef} onChange={(e) => setInvoiceRef(e.target.value)} /></div>
          </div>

          <div className="space-y-2 rounded-md border p-3">
            <div className="flex justify-between"><Label>Received Items</Label><Button type="button" variant="outline" size="sm" onClick={() => { const f = items[0]; if (f) setLines((p) => [...p, { inventoryItemId: f.id, unitCode: f.baseUnitCode, qty: '1', unitCostRupees: '0', taxPct: String(f.gstPct), expiryDate: '' }]); }}>+ Add</Button></div>
            {lines.map((ln, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2">
                <div className="col-span-3"><Select value={ln.inventoryItemId} onValueChange={(v) => { const it = items.find((i) => i.id === v); setLines((p) => p.map((r, i) => i === idx ? { ...r, inventoryItemId: v, unitCode: it?.baseUnitCode ?? 'g', taxPct: String(it?.gstPct ?? 0) } : r)); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{items.map((i) => <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>)}</SelectContent></Select></div>
                <Input className="col-span-2" type="number" placeholder="Qty" value={ln.qty} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, qty: e.target.value } : r))} />
                <Input className="col-span-1" placeholder="Unit" value={ln.unitCode} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, unitCode: e.target.value } : r))} />
                <Input className="col-span-2" type="number" placeholder="₹/unit" value={ln.unitCostRupees} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, unitCostRupees: e.target.value } : r))} />
                <Input className="col-span-1" type="number" placeholder="GST%" value={ln.taxPct} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, taxPct: e.target.value } : r))} />
                <Input className="col-span-2" type="date" value={ln.expiryDate} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, expiryDate: e.target.value } : r))} />
                <Button type="button" variant="ghost" size="sm" className="col-span-1 text-destructive" onClick={() => setLines((p) => p.filter((_, i) => i !== idx))}>×</Button>
              </div>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1"><Label>Freight (₹)</Label><Input type="number" value={freight} onChange={(e) => setFreight(e.target.value)} /></div>
            <div className="space-y-1"><Label>Paid Now (₹)</Label><Input type="number" value={paid} onChange={(e) => setPaid(e.target.value)} /></div>
            <div className="space-y-1"><Label>Payment Mode</Label><Select value={paymentMode} onValueChange={setPaymentMode}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="CREDIT">Credit</SelectItem><SelectItem value="CASH">Cash</SelectItem><SelectItem value="UPI">UPI</SelectItem><SelectItem value="BANK_TRANSFER">Bank Transfer</SelectItem></SelectContent></Select></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={isPending || lines.length === 0} onClick={() => startTransition(async () => {
              const res = await createGrnAction({
                outletId,
                poId: poId === 'DIRECT' ? null : poId,
                supplierId: supplierId === 'NONE' ? null : supplierId,
                isDirectPurchase: poId === 'DIRECT',
                invoiceRef,
                freightRupees: Number(freight) || 0,
                discountRupees: 0,
                paidRupees: Number(paid) || 0,
                paymentMode,
                notes: '',
                items: lines.map((l) => ({ poItemId: l.poItemId ?? null, inventoryItemId: l.inventoryItemId, unitCode: l.unitCode, qty: Number(l.qty), unitCostRupees: Number(l.unitCostRupees) || 0, discountRupees: 0, taxPct: Number(l.taxPct) || 0, expiryDate: l.expiryDate || null })),
              });
              if (!res.ok) return void toast.error(res.error);
              toast.success(res.message ?? 'Posted.');
              setOpen(false);
              router.refresh();
            })}>Post GRN to Stock</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
