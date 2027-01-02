'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { createWastageAction, reviewWastageAction } from '@/app/actions/inventory-master-actions';
import { WASTAGE_TYPES, type WastageType } from '@/lib/inventory-settings';
import { formatINR, formatISTDateTime, formatQty } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function WastageClient({
  outletId,
  items,
  logs,
}: {
  outletId: string;
  items: Array<{ id: string; name: string; baseUnitCode: string }>;
  logs: Array<{ id: string; itemName: string; qtyTh: number; unitCode: string; wastageType: string; reason: string; approvalStatus: string; costMinor: number; actorName: string; createdAt: string }>;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [itemId, setItemId] = useState(items[0]?.id ?? '');
  const [unitCode, setUnitCode] = useState(items[0]?.baseUnitCode ?? 'g');
  const [qty, setQty] = useState('1');
  const [type, setType] = useState<WastageType>('SPOILAGE');
  const [reason, setReason] = useState('');

  const totalCostMinor = logs.filter((l) => l.approvalStatus === 'POSTED').reduce((s, l) => s + l.costMinor, 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Card className="px-4 py-2"><CardHeader className="p-0 pb-1"><CardTitle className="text-xs font-medium text-muted-foreground">Total Posted Wastage Cost</CardTitle></CardHeader><CardContent className="p-0 text-xl font-semibold text-destructive">{formatINR(totalCostMinor)}</CardContent></Card>
        <Button size="sm" onClick={() => { setItemId(items[0]?.id ?? ''); setUnitCode(items[0]?.baseUnitCode ?? 'g'); setReason(''); setOpen(true); }}>+ Record Wastage</Button>
      </div>
      <Card><CardContent className="pt-4">
        <Table>
          <TableHeader><TableRow><TableHead>Item</TableHead><TableHead>Type</TableHead><TableHead>Qty</TableHead><TableHead>Est. Cost</TableHead><TableHead>Reason</TableHead><TableHead>Status</TableHead><TableHead>Date</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
          <TableBody>
            {logs.length === 0 ? <TableRow><TableCell colSpan={8} className="py-8 text-center text-muted-foreground">No wastage logged yet.</TableCell></TableRow>
              : logs.map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="font-medium">{l.itemName}</TableCell>
                  <TableCell><Badge variant="outline">{l.wastageType}</Badge></TableCell>
                  <TableCell>{formatQty(l.qtyTh, l.unitCode)}</TableCell>
                  <TableCell>{formatINR(l.costMinor)}</TableCell>
                  <TableCell className="text-xs">{l.reason}</TableCell>
                  <TableCell><Badge variant={l.approvalStatus === 'PENDING_APPROVAL' ? 'secondary' : 'outline'}>{l.approvalStatus}</Badge></TableCell>
                  <TableCell className="text-xs text-muted-foreground">{formatISTDateTime(l.createdAt)}</TableCell>
                  <TableCell className="space-x-1 text-right">
                    {l.approvalStatus === 'PENDING_APPROVAL' && (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            startTransition(async () => {
                              const res = await reviewWastageAction({ outletId, id: l.id, decision: 'APPROVE' });
                              if (!res.ok) return void toast.error(res.error);
                              toast.success(res.message ?? 'Wastage approved.');
                              router.refresh();
                            })
                          }
                        >
                          Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-destructive"
                          onClick={() =>
                            startTransition(async () => {
                              const res = await reviewWastageAction({ outletId, id: l.id, decision: 'REJECT' });
                              if (!res.ok) return void toast.error(res.error);
                              toast.success(res.message ?? 'Wastage rejected.');
                              router.refresh();
                            })
                          }
                        >
                          Reject
                        </Button>
                      </>
                    )}
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </CardContent></Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Record Wastage / Staff Meal</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1"><Label>Raw Material</Label><Select value={itemId} onValueChange={(v) => { const it = items.find((i) => i.id === v); setItemId(v); setUnitCode(it?.baseUnitCode ?? 'g'); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{items.map((i) => <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>)}</SelectContent></Select></div>
            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1"><Label>Type</Label><Select value={type} onValueChange={(v) => setType(v as WastageType)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{WASTAGE_TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent></Select></div>
              <div className="space-y-1"><Label>Qty</Label><Input type="number" step="0.01" value={qty} onChange={(e) => setQty(e.target.value)} /></div>
              <div className="space-y-1"><Label>Unit</Label><Input value={unitCode} onChange={(e) => setUnitCode(e.target.value)} /></div>
            </div>
            <div className="space-y-1"><Label>Reason *</Label><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Milk curdled overnight" /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={isPending || !itemId} onClick={() => startTransition(async () => {
              const res = await createWastageAction({ outletId, inventoryItemId: itemId, unitCode, qty: Number(qty) || 1, wastageType: type, reason, notes: '' });
              if (!res.ok) return void toast.error(res.error);
              toast.success(res.message ?? 'Recorded.');
              setOpen(false);
              router.refresh();
            })}>Save Wastage</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
