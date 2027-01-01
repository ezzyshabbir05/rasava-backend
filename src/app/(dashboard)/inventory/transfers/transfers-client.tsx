'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { createStockTransferAction, receiveInterOutletTransferAction } from '@/app/actions/inventory-movement-actions';
import { formatINR, formatISTDateTime } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function TransfersClient({
  outletId,
  storageAreas,
  items,
  otherOutlets,
  transfers,
}: {
  outletId: string;
  storageAreas: string[];
  items: Array<{ id: string; name: string; baseUnitCode: string }>;
  otherOutlets: Array<{ id: string; tradeName: string }>;
  transfers: Array<{ id: string; transferNumber: string; transferScope: string; routeLabel: string; status: string; totalMinor: number; canReceive: boolean; createdAt: string }>;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<'INTRA_OUTLET' | 'INTER_OUTLET'>('INTRA_OUTLET');
  const [fromArea, setFromArea] = useState(storageAreas[0] ?? 'Dry Store');
  const [toArea, setToArea] = useState(storageAreas[1] ?? storageAreas[0] ?? 'Kitchen Line');
  const [toOutletId, setToOutletId] = useState(otherOutlets[0]?.id ?? '');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Array<{ inventoryItemId: string; unitCode: string; qty: string }>>([]);

  function openNew() {
    const f = items[0];
    setLines(f ? [{ inventoryItemId: f.id, unitCode: f.baseUnitCode, qty: '1' }] : []);
    setOpen(true);
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end"><Button size="sm" onClick={openNew}>+ New Transfer</Button></div>
      <Card><CardContent className="pt-4">
        <Table>
          <TableHeader><TableRow><TableHead>Transfer #</TableHead><TableHead>Scope</TableHead><TableHead>Route</TableHead><TableHead>Value</TableHead><TableHead>Status</TableHead><TableHead>Date</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
          <TableBody>
            {transfers.length === 0 ? <TableRow><TableCell colSpan={7} className="py-8 text-center text-muted-foreground">No transfers yet.</TableCell></TableRow>
              : transfers.map((t) => (
                <TableRow key={t.id}>
                  <TableCell className="font-mono text-xs">{t.transferNumber}</TableCell>
                  <TableCell><Badge variant="outline">{t.transferScope}</Badge></TableCell>
                  <TableCell className="text-xs font-medium">{t.routeLabel}</TableCell>
                  <TableCell>{formatINR(t.totalMinor)}</TableCell>
                  <TableCell><Badge variant={t.status === 'RECEIVED' ? 'default' : 'secondary'}>{t.status}</Badge></TableCell>
                  <TableCell className="text-xs text-muted-foreground">{formatISTDateTime(t.createdAt)}</TableCell>
                  <TableCell className="text-right">
                    {t.canReceive && (
                      <Button size="sm" disabled={isPending} onClick={() => startTransition(async () => { const res = await receiveInterOutletTransferAction({ outletId, transferId: t.id }); if (!res.ok) return void toast.error(res.error); toast.success('Received.'); router.refresh(); })}>Receive</Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </CardContent></Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader><DialogTitle>Create Internal Transfer</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label>Transfer Scope</Label>
              <Select value={scope} onValueChange={(v) => setScope(v as 'INTRA_OUTLET' | 'INTER_OUTLET')}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="INTRA_OUTLET">Intra-Outlet (Storage Area → Area)</SelectItem>
                  <SelectItem value="INTER_OUTLET">Inter-Outlet (Central Kitchen ↔ Branch)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {scope === 'INTRA_OUTLET' ? (
              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1"><Label>From Area</Label><Select value={fromArea} onValueChange={setFromArea}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{storageAreas.map((a) => <SelectItem key={a} value={a}>{a}</SelectItem>)}</SelectContent></Select></div>
                <div className="space-y-1"><Label>To Area</Label><Select value={toArea} onValueChange={setToArea}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{storageAreas.map((a) => <SelectItem key={a} value={a}>{a}</SelectItem>)}</SelectContent></Select></div>
              </div>
            ) : (
              <div className="space-y-1"><Label>Destination Outlet</Label><Select value={toOutletId} onValueChange={setToOutletId}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{otherOutlets.length === 0 ? <SelectItem value="NONE">No other outlets</SelectItem> : otherOutlets.map((o) => <SelectItem key={o.id} value={o.id}>{o.tradeName}</SelectItem>)}</SelectContent></Select></div>
            )}
            <div className="space-y-2 rounded-md border p-3">
              <div className="flex justify-between"><Label>Items</Label><Button type="button" variant="outline" size="sm" onClick={() => { const f = items[0]; if (f) setLines((p) => [...p, { inventoryItemId: f.id, unitCode: f.baseUnitCode, qty: '1' }]); }}>+ Add</Button></div>
              {lines.map((ln, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2">
                  <div className="col-span-6"><Select value={ln.inventoryItemId} onValueChange={(v) => { const it = items.find((i) => i.id === v); setLines((p) => p.map((r, i) => i === idx ? { ...r, inventoryItemId: v, unitCode: it?.baseUnitCode ?? 'g' } : r)); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{items.map((i) => <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>)}</SelectContent></Select></div>
                  <Input className="col-span-3" type="number" value={ln.qty} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, qty: e.target.value } : r))} />
                  <Input className="col-span-2" value={ln.unitCode} onChange={(e) => setLines((p) => p.map((r, i) => i === idx ? { ...r, unitCode: e.target.value } : r))} />
                  <Button type="button" variant="ghost" size="sm" className="col-span-1 text-destructive" onClick={() => setLines((p) => p.filter((_, i) => i !== idx))}>×</Button>
                </div>
              ))}
            </div>
            <Input placeholder="Notes / challan ref" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={isPending || lines.length === 0} onClick={() => startTransition(async () => {
              const res = await createStockTransferAction({ outletId, transferScope: scope, fromStorageArea: fromArea, toStorageArea: toArea, toOutletId: scope === 'INTER_OUTLET' && toOutletId !== 'NONE' ? toOutletId : null, notes, dispatchNow: true, items: lines.map((l) => ({ inventoryItemId: l.inventoryItemId, unitCode: l.unitCode, qty: Number(l.qty), notes: '' })) });
              if (!res.ok) return void toast.error(res.error);
              toast.success(res.message ?? 'Dispatched.');
              setOpen(false);
              router.refresh();
            })}>Dispatch Transfer</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
