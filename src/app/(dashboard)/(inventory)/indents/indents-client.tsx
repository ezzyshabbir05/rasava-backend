'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { convertIndentToPoAction, createIndentAction, updateIndentStatusAction } from '@/app/actions/inventory-procurement-actions';
import { formatISTDateTime } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function IndentsClient({
  outletId,
  items,
  vendors,
  otherOutlets,
  indents,
}: {
  outletId: string;
  items: Array<{ id: string; name: string; baseUnitCode: string }>;
  vendors: Array<{ id: string; name: string }>;
  otherOutlets: Array<{ id: string; tradeName: string }>;
  indents: Array<{ id: string; indentNumber: string; requestType: string; status: string; neededByDate: string | null; requestedBy: string; createdAt: string; lines: string[] }>;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [reqType, setReqType] = useState<'PURCHASE' | 'INTERNAL_TRANSFER'>('PURCHASE');
  const [targetOutletId, setTargetOutletId] = useState('NONE');
  const [neededBy, setNeededBy] = useState('');
  const [lines, setLines] = useState<Array<{ inventoryItemId: string; unitCode: string; qty: string }>>([]);

  const [convId, setConvId] = useState<string | null>(null);
  const [vendorId, setVendorId] = useState(vendors[0]?.id ?? '');

  function openNew() {
    const f = items[0];
    setLines(f ? [{ inventoryItemId: f.id, unitCode: f.baseUnitCode, qty: '1' }] : []);
    setOpen(true);
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end"><Button size="sm" onClick={openNew}>+ Raise Indent</Button></div>
      <Card><CardContent className="pt-4">
        <Table>
          <TableHeader><TableRow><TableHead>Indent #</TableHead><TableHead>Type</TableHead><TableHead>Items</TableHead><TableHead>Needed By</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
          <TableBody>
            {indents.length === 0 ? <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground">No indents raised yet.</TableCell></TableRow>
              : indents.map((ind) => (
                <TableRow key={ind.id}>
                  <TableCell className="font-mono text-xs">{ind.indentNumber}</TableCell>
                  <TableCell><Badge variant="outline">{ind.requestType}</Badge></TableCell>
                  <TableCell className="text-xs">{ind.lines.join(', ')}</TableCell>
                  <TableCell className="text-xs">{ind.neededByDate || formatISTDateTime(ind.createdAt)}</TableCell>
                  <TableCell><Badge variant={ind.status === 'APPROVED' ? 'default' : 'secondary'}>{ind.status}</Badge></TableCell>
                  <TableCell className="space-x-1 text-right">
                    {(ind.status === 'DRAFT' || ind.status === 'SUBMITTED') && (
                      <Button variant="outline" size="sm" onClick={() => startTransition(async () => { const res = await updateIndentStatusAction({ outletId, id: ind.id, status: 'APPROVED' }); if (!res.ok) return void toast.error(res.error); router.refresh(); })}>Approve</Button>
                    )}
                    {ind.status === 'APPROVED' && ind.requestType === 'PURCHASE' && (
                      <Button size="sm" onClick={() => { setConvId(ind.id); setVendorId(vendors[0]?.id ?? ''); }}>Convert to PO</Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </CardContent></Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader><DialogTitle>Raise Stock Indent</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1"><Label>Request Type</Label><Select value={reqType} onValueChange={(v) => setReqType(v as 'PURCHASE' | 'INTERNAL_TRANSFER')}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="PURCHASE">External Purchase</SelectItem><SelectItem value="INTERNAL_TRANSFER">Central Kitchen Transfer</SelectItem></SelectContent></Select></div>
              <div className="space-y-1"><Label>Needed By</Label><Input type="date" value={neededBy} onChange={(e) => setNeededBy(e.target.value)} /></div>
            </div>
            {reqType === 'INTERNAL_TRANSFER' && (
              <div className="space-y-1"><Label>Request From Outlet</Label><Select value={targetOutletId} onValueChange={setTargetOutletId}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="NONE">Select outlet</SelectItem>{otherOutlets.map((o) => <SelectItem key={o.id} value={o.id}>{o.tradeName}</SelectItem>)}</SelectContent></Select></div>
            )}
            <div className="space-y-2 rounded-md border p-3">
              <div className="flex justify-between"><Label>Items</Label><Button type="button" variant="outline" size="sm" onClick={() => { const f = items[0]; if (f) setLines((p) => [...p, { inventoryItemId: f.id, unitCode: f.baseUnitCode, qty: '1' }]); }}>+ Add</Button></div>
              {lines.map((ln, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2">
                  <div className="col-span-6"><Select value={ln.inventoryItemId} onValueChange={(v) => { const it = items.find((i) => i.id === v); setLines((p) => p.map((r, i) => i === idx ? { ...r, inventoryItemId: v, unitCode: it?.baseUnitCode ?? 'g' } : r)); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{items.map((i) => <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>)}</SelectContent></Select></div>
                  <Input className="col-span-3" type="number" step="0.01" value={ln.qty} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, qty: e.target.value } : r))} />
                  <Input className="col-span-2" value={ln.unitCode} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, unitCode: e.target.value } : r))} />
                  <Button type="button" variant="ghost" size="sm" className="col-span-1 text-destructive" onClick={() => setLines((p) => p.filter((_, i) => i !== idx))}>×</Button>
                </div>
              ))}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={isPending || lines.length === 0} onClick={() => startTransition(async () => {
              const res = await createIndentAction({ outletId, requestType: reqType, targetOutletId: targetOutletId === 'NONE' ? null : targetOutletId, neededByDate: neededBy || null, notes: '', submitImmediately: true, items: lines.map((l) => ({ inventoryItemId: l.inventoryItemId, unitCode: l.unitCode, qty: Number(l.qty), notes: '' })) });
              if (!res.ok) return void toast.error(res.error);
              toast.success(res.message ?? 'Raised.');
              setOpen(false);
              router.refresh();
            })}>Submit Indent</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(convId)} onOpenChange={(o) => !o && setConvId(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Convert Indent to Draft PO</DialogTitle></DialogHeader>
          <div className="space-y-1"><Label>Supplier</Label><Select value={vendorId} onValueChange={setVendorId}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{vendors.map((v) => <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>)}</SelectContent></Select></div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConvId(null)}>Cancel</Button>
            <Button disabled={isPending || !vendorId} onClick={() => convId && startTransition(async () => {
              const res = await convertIndentToPoAction({ outletId, indentId: convId, supplierId: vendorId });
              if (!res.ok) return void toast.error(res.error);
              toast.success(res.message ?? 'Converted.');
              setConvId(null);
              router.refresh();
            })}>Create Draft PO</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
