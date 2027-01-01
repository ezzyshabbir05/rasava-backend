'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { createStockCountAction, postStockCountAction, voidStockCountAction } from '@/app/actions/inventory-master-actions';
import { formatINR, formatISTDateTime, formatQty } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

interface CountLine {
  id: string;
  itemName: string;
  unitCode: string;
  systemQtyTh: number;
  countedQtyTh: number;
  varianceQtyTh: number;
  varianceCostMinor: number;
}

interface CountRow {
  id: string;
  countNumber: string;
  countType: string;
  countScope: string;
  storageArea: string | null;
  isBlind: boolean;
  status: string;
  varianceCostMinor: number;
  unexplainedVarianceMinor: number;
  createdAt: string;
  lines: CountLine[];
}

export function StockAuditClient({
  outletId,
  storageAreas,
  freezeBeforeDate,
  mismatchCount,
  counts,
  ledger,
}: {
  outletId: string;
  storageAreas: string[];
  freezeBeforeDate: string | null;
  mismatchCount: number;
  counts: CountRow[];
  ledger: Array<{ id: string; itemName: string; unitCode: string; movementType: string; baseDeltaTh: number; totalCostMinor: number; notes: string; actorName: string; createdAt: string }>;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [createOpen, setCreateOpen] = useState(false);
  const [countType, setCountType] = useState<'OPENING' | 'CLOSING' | 'PHYSICAL_AUDIT' | 'CYCLE'>('CLOSING');
  const [scope, setScope] = useState<'FULL' | 'AREA' | 'CYCLE'>('FULL');
  const [area, setArea] = useState(storageAreas[0] ?? 'Dry Store');

  const [activeCount, setActiveCount] = useState<CountRow | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});

  function openCount(c: CountRow) {
    setActiveCount(c);
    const map: Record<string, string> = {};
    for (const ln of c.lines) map[ln.id] = c.isBlind && c.status === 'DRAFT' ? '' : String(ln.countedQtyTh / 1000);
    setEdits(map);
  }

  return (
    <div className="space-y-4">
      {mismatchCount > 0 && (
        <Card className="border-destructive/50">
          <CardHeader className="py-3">
            <CardTitle className="text-sm text-destructive">Ledger Reconciliation Notice</CardTitle>
            <CardDescription className="text-xs">{mismatchCount} item(s) show a difference between cached stock and summed ledger deltas. Run a Physical Audit to reconcile.</CardDescription>
          </CardHeader>
        </Card>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-muted-foreground">
          Period lock: {freezeBeforeDate ? <Badge variant="secondary">Locked before {freezeBeforeDate}</Badge> : 'Unlocked'}{' '}
          <Link href="/inventory/settings" className="underline">Configure</Link>
        </div>
        <Button size="sm" onClick={() => setCreateOpen(true)}>+ Start Stock Count</Button>
      </div>

      <Tabs defaultValue="counts" className="space-y-4">
        <TabsList>
          <TabsTrigger value="counts">Counts &amp; Audits ({counts.length})</TabsTrigger>
          <TabsTrigger value="ledger">Immutable Stock Ledger ({ledger.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="counts">
          <Card><CardContent className="pt-4">
            <Table>
              <TableHeader><TableRow><TableHead>Audit #</TableHead><TableHead>Type</TableHead><TableHead>Scope</TableHead><TableHead>Variance (₹)</TableHead><TableHead>Status</TableHead><TableHead>Date</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
              <TableBody>
                {counts.length === 0 ? <TableRow><TableCell colSpan={7} className="py-8 text-center text-muted-foreground">No stock counts created yet.</TableCell></TableRow>
                  : counts.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell className="font-mono text-xs">{c.countNumber}</TableCell>
                      <TableCell><Badge variant="outline">{c.countType}</Badge></TableCell>
                      <TableCell className="text-xs">{c.countScope}{c.storageArea ? ` (${c.storageArea})` : ''}{c.isBlind ? ' · Blind' : ''}</TableCell>
                      <TableCell className={c.varianceCostMinor < 0 ? 'text-destructive' : ''}>{formatINR(c.varianceCostMinor)}</TableCell>
                      <TableCell><Badge variant={c.status === 'POSTED' ? 'default' : 'secondary'}>{c.status}</Badge></TableCell>
                      <TableCell className="text-xs text-muted-foreground">{formatISTDateTime(c.createdAt)}</TableCell>
                      <TableCell className="space-x-1 text-right">
                        <Button size="sm" variant="outline" onClick={() => openCount(c)}>{c.status === 'DRAFT' ? 'Enter Counts' : 'View'}</Button>
                        {c.status === 'DRAFT' && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-destructive"
                            onClick={() =>
                              startTransition(async () => {
                                const res = await voidStockCountAction({ outletId, id: c.id });
                                if (!res.ok) return void toast.error(res.error);
                                toast.success(res.message ?? 'Stock count voided.');
                                router.refresh();
                              })
                            }
                          >
                            Void
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>

        <TabsContent value="ledger">
          <Card><CardContent className="pt-4">
            <Table>
              <TableHeader><TableRow><TableHead>When</TableHead><TableHead>Item</TableHead><TableHead>Movement</TableHead><TableHead>Delta</TableHead><TableHead>Cost</TableHead><TableHead>Notes / Actor</TableHead></TableRow></TableHeader>
              <TableBody>
                {ledger.length === 0 ? <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground">No stock movements recorded yet.</TableCell></TableRow>
                  : ledger.map((l) => (
                    <TableRow key={l.id}>
                      <TableCell className="text-xs">{formatISTDateTime(l.createdAt)}</TableCell>
                      <TableCell className="font-medium">{l.itemName}</TableCell>
                      <TableCell><Badge variant="outline">{l.movementType}</Badge></TableCell>
                      <TableCell className={l.baseDeltaTh < 0 ? 'text-destructive' : 'text-emerald-600'}>{l.baseDeltaTh > 0 ? '+' : ''}{formatQty(l.baseDeltaTh, l.unitCode)}</TableCell>
                      <TableCell>{formatINR(l.totalCostMinor)}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">{l.notes || l.actorName}</TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>
      </Tabs>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Start Stock Count / Audit</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1"><Label>Count Type</Label><Select value={countType} onValueChange={(v) => setCountType(v as 'OPENING' | 'CLOSING' | 'PHYSICAL_AUDIT' | 'CYCLE')}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="OPENING">Opening Stock</SelectItem><SelectItem value="CLOSING">Closing Stock</SelectItem><SelectItem value="PHYSICAL_AUDIT">Physical Audit</SelectItem><SelectItem value="CYCLE">Cycle Count</SelectItem></SelectContent></Select></div>
            <div className="space-y-1"><Label>Scope</Label><Select value={scope} onValueChange={(v) => setScope(v as 'FULL' | 'AREA' | 'CYCLE')}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="FULL">All Active Items</SelectItem><SelectItem value="AREA">Single Storage Area</SelectItem><SelectItem value="CYCLE">Cycle Count</SelectItem></SelectContent></Select></div>
            {scope === 'AREA' && (
              <div className="space-y-1"><Label>Storage Area</Label><Select value={area} onValueChange={setArea}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{storageAreas.map((a) => <SelectItem key={a} value={a}>{a}</SelectItem>)}</SelectContent></Select></div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button disabled={isPending} onClick={() => startTransition(async () => {
              const res = await createStockCountAction({ outletId, countType, countScope: scope, storageArea: scope === 'AREA' ? area : null, notes: '' });
              if (!res.ok) return void toast.error(res.error);
              toast.success(res.message ?? 'Created.');
              setCreateOpen(false);
              router.refresh();
            })}>Create Draft</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(activeCount)} onOpenChange={(o) => !o && setActiveCount(null)}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          <DialogHeader><DialogTitle>{activeCount?.countNumber} — {activeCount?.countType}{activeCount?.isBlind ? ' (Blind Count)' : ''}</DialogTitle></DialogHeader>
          <Table>
            <TableHeader><TableRow><TableHead>Item</TableHead>{!activeCount?.isBlind || activeCount?.status === 'POSTED' ? <TableHead>System Qty</TableHead> : null}<TableHead>Counted Qty</TableHead>{activeCount?.status === 'POSTED' && <TableHead>Variance</TableHead>}</TableRow></TableHeader>
            <TableBody>
              {activeCount?.lines.map((ln) => (
                <TableRow key={ln.id}>
                  <TableCell className="font-medium">{ln.itemName}</TableCell>
                  {(!activeCount.isBlind || activeCount.status === 'POSTED') && <TableCell>{formatQty(ln.systemQtyTh, ln.unitCode)}</TableCell>}
                  <TableCell>
                    {activeCount.status === 'DRAFT' ? (
                      <div className="flex items-center gap-2"><Input type="number" step="0.01" className="w-28" value={edits[ln.id] ?? ''} onChange={(e) => setEdits((p) => ({ ...p, [ln.id]: e.target.value }))} /><span className="text-xs text-muted-foreground">{ln.unitCode}</span></div>
                    ) : formatQty(ln.countedQtyTh, ln.unitCode)}
                  </TableCell>
                  {activeCount.status === 'POSTED' && <TableCell className={ln.varianceQtyTh < 0 ? 'text-destructive' : ''}>{formatQty(ln.varianceQtyTh, ln.unitCode)} ({formatINR(ln.varianceCostMinor)})</TableCell>}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <DialogFooter>
            <Button variant="outline" onClick={() => setActiveCount(null)}>Close</Button>
            {activeCount?.status === 'DRAFT' && (
              <Button disabled={isPending} onClick={() => startTransition(async () => {
                const payloadLines = activeCount.lines.filter((l) => (edits[l.id] ?? '').trim() !== '').map((l) => ({ id: l.id, countedQty: Number(edits[l.id]) || 0 }));
                if (payloadLines.length === 0) return void toast.error('Enter at least one counted quantity.');
                const res = await postStockCountAction({ outletId, stockCountId: activeCount.id, lines: payloadLines });
                if (!res.ok) return void toast.error(res.error);
                toast.success(res.message ?? 'Posted.');
                setActiveCount(null);
                router.refresh();
              })}>Approve &amp; Post Variances</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
