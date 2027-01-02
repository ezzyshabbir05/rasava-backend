'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { recordSupplierPaymentAction, upsertSupplierAction } from '@/app/actions/inventory-procurement-actions';
import { THIRD_PARTY_TYPES, type ThirdPartyType } from '@/lib/inventory-settings';
import { formatINR, formatISTDateTime } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

interface PartyRow {
  id: string;
  name: string;
  thirdPartyType: ThirdPartyType;
  contactPerson: string;
  phone: string;
  email: string;
  gstin: string;
  panNumber: string;
  address: string;
  paymentTermsDays: number;
  leadTimeDays: number;
  creditLimitMinor: number;
  linkedOutletId: string | null;
  bankAccount: string;
  ifsc: string;
  upiId: string;
  notes: string;
  dueMinor: number;
}

export function SuppliersClient({
  outletId,
  outlets,
  parties,
  unpaidGrns,
  payments,
  prices,
}: {
  outletId: string;
  outlets: Array<{ id: string; tradeName: string }>;
  parties: PartyRow[];
  unpaidGrns: Array<{ id: string; grnNumber: string; supplierId: string; dueMinor: number }>;
  payments: Array<{ id: string; supplierName: string; amountMinor: number; paymentMode: string; referenceNo: string; paidAt: string }>;
  prices: Array<{ id: string; supplierName: string; itemName: string; unitCode: string; unitCostMinor: number; recordedAt: string }>;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<string | undefined>();
  const [name, setName] = useState('');
  const [type, setType] = useState<ThirdPartyType>('SUPPLIER');
  const [contact, setContact] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [gstin, setGstin] = useState('');
  const [pan, setPan] = useState('');
  const [address, setAddress] = useState('');
  const [terms, setTerms] = useState('0');
  const [lead, setLead] = useState('0');
  const [upiId, setUpiId] = useState('');

  const [payOpen, setPayOpen] = useState(false);
  const [payPartyId, setPayPartyId] = useState('');
  const [payGrnId, setPayGrnId] = useState('NONE');
  const [payAmt, setPayAmt] = useState('');
  const [payMode, setPayMode] = useState('BANK_TRANSFER');
  const [payRef, setPayRef] = useState('');

  function openNew() {
    setEditId(undefined); setName(''); setType('SUPPLIER'); setContact(''); setPhone('');
    setEmail(''); setGstin(''); setPan(''); setAddress(''); setTerms('7'); setLead('1'); setUpiId('');
    setOpen(true);
  }
  function openEdit(p: PartyRow) {
    setEditId(p.id); setName(p.name); setType(p.thirdPartyType); setContact(p.contactPerson); setPhone(p.phone);
    setEmail(p.email); setGstin(p.gstin); setPan(p.panNumber); setAddress(p.address); setTerms(String(p.paymentTermsDays)); setLead(String(p.leadTimeDays)); setUpiId(p.upiId);
    setOpen(true);
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="sm" onClick={() => { setPayPartyId(parties[0]?.id ?? ''); setPayGrnId('NONE'); setPayAmt(''); setPayRef(''); setPayOpen(true); }}>Record Payment</Button>
        <Button size="sm" onClick={openNew}>+ Add Party</Button>
      </div>

      <Tabs defaultValue="dir" className="space-y-4">
        <TabsList>
          <TabsTrigger value="dir">Directory ({parties.length})</TabsTrigger>
          <TabsTrigger value="prices">Price Matrix ({prices.length})</TabsTrigger>
          <TabsTrigger value="payments">Payments ({payments.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="dir">
          <Card><CardContent className="pt-4">
            <Table>
              <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Type</TableHead><TableHead>Contact</TableHead><TableHead>GSTIN / Terms</TableHead><TableHead>Balance Due</TableHead><TableHead className="text-right">Actions</TableHead></TableRow></TableHeader>
              <TableBody>
                {parties.length === 0 ? (
                  <TableRow><TableCell colSpan={6} className="py-8 text-center text-muted-foreground">No suppliers or third parties added yet.</TableCell></TableRow>
                ) : parties.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="font-medium">{p.name}</TableCell>
                    <TableCell><Badge variant="outline">{p.thirdPartyType}</Badge></TableCell>
                    <TableCell className="text-xs">{p.contactPerson}{p.phone ? ` · ${p.phone}` : ''}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{p.gstin || '—'} · {p.paymentTermsDays}d terms · {p.leadTimeDays}d lead</TableCell>
                    <TableCell className={p.dueMinor > 0 ? 'font-medium text-destructive' : ''}>{formatINR(p.dueMinor)}</TableCell>
                    <TableCell className="text-right"><Button variant="outline" size="sm" onClick={() => openEdit(p)}>Edit</Button></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>

        <TabsContent value="prices">
          <Card><CardContent className="pt-4">
            <Table>
              <TableHeader><TableRow><TableHead>Item</TableHead><TableHead>Supplier</TableHead><TableHead>Rate</TableHead><TableHead>Recorded</TableHead></TableRow></TableHeader>
              <TableBody>
                {prices.length === 0 ? <TableRow><TableCell colSpan={4} className="py-8 text-center text-muted-foreground">Prices populate automatically as you post GRNs.</TableCell></TableRow>
                  : prices.map((pr) => (
                    <TableRow key={pr.id}>
                      <TableCell className="font-medium">{pr.itemName}</TableCell>
                      <TableCell>{pr.supplierName}</TableCell>
                      <TableCell>{formatINR(pr.unitCostMinor)} / {pr.unitCode}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">{formatISTDateTime(pr.recordedAt)}</TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>

        <TabsContent value="payments">
          <Card><CardContent className="pt-4">
            <Table>
              <TableHeader><TableRow><TableHead>Party</TableHead><TableHead>Amount</TableHead><TableHead>Mode</TableHead><TableHead>Reference</TableHead><TableHead>Date</TableHead></TableRow></TableHeader>
              <TableBody>
                {payments.length === 0 ? <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">No payments recorded yet.</TableCell></TableRow>
                  : payments.map((pay) => (
                    <TableRow key={pay.id}>
                      <TableCell className="font-medium">{pay.supplierName}</TableCell>
                      <TableCell>{formatINR(pay.amountMinor)}</TableCell>
                      <TableCell><Badge variant="outline">{pay.paymentMode}</Badge></TableCell>
                      <TableCell className="text-xs">{pay.referenceNo || '—'}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">{formatISTDateTime(pay.paidAt)}</TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </TabsContent>
      </Tabs>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader><DialogTitle>{editId ? 'Edit Party' : 'Add Supplier / Third Party'}</DialogTitle></DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1 sm:col-span-2"><Label>Name *</Label><Input value={name} onChange={(e) => setName(e.target.value)} /></div>
            <div className="space-y-1"><Label>Type</Label><Select value={type} onValueChange={(v) => setType(v as ThirdPartyType)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{THIRD_PARTY_TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent></Select></div>
            <div className="space-y-1"><Label>Contact Person</Label><Input value={contact} onChange={(e) => setContact(e.target.value)} /></div>
            <div className="space-y-1"><Label>Phone</Label><Input value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
            <div className="space-y-1"><Label>Email</Label><Input value={email} onChange={(e) => setEmail(e.target.value)} /></div>
            <div className="space-y-1"><Label>GSTIN</Label><Input value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase())} maxLength={15} /></div>
            <div className="space-y-1"><Label>PAN</Label><Input value={pan} onChange={(e) => setPan(e.target.value.toUpperCase())} maxLength={10} /></div>
            <div className="space-y-1"><Label>Credit Terms (days)</Label><Input type="number" value={terms} onChange={(e) => setTerms(e.target.value)} /></div>
            <div className="space-y-1"><Label>Lead Time (days)</Label><Input type="number" value={lead} onChange={(e) => setLead(e.target.value)} /></div>
            <div className="space-y-1 sm:col-span-2"><Label>UPI ID</Label><Input value={upiId} onChange={(e) => setUpiId(e.target.value)} /></div>
            <div className="space-y-1 sm:col-span-2"><Label>Address</Label><Input value={address} onChange={(e) => setAddress(e.target.value)} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={isPending || !name.trim()} onClick={() => startTransition(async () => {
              const res = await upsertSupplierAction({ outletId, id: editId, name, thirdPartyType: type, contactPerson: contact, phone, email: email || null, gstin: gstin || null, panNumber: pan || null, address, paymentTermsDays: Number(terms) || 0, leadTimeDays: Number(lead) || 0, creditLimitRupees: 0, notes: '', upiId });
              if (!res.ok) return void toast.error(res.error);
              toast.success(res.message ?? 'Saved.');
              setOpen(false);
              router.refresh();
            })}>Save Party</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={payOpen} onOpenChange={setPayOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Record Supplier Payment</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1"><Label>Party</Label><Select value={payPartyId} onValueChange={setPayPartyId}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{parties.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent></Select></div>
            <div className="space-y-1"><Label>Link to GRN (optional)</Label><Select value={payGrnId} onValueChange={setPayGrnId}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="NONE">On-account payment</SelectItem>{unpaidGrns.filter((g) => g.supplierId === payPartyId).map((g) => <SelectItem key={g.id} value={g.id}>{g.grnNumber} (Due: {formatINR(g.dueMinor)})</SelectItem>)}</SelectContent></Select></div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1"><Label>Amount (₹)</Label><Input type="number" step="0.01" value={payAmt} onChange={(e) => setPayAmt(e.target.value)} /></div>
              <div className="space-y-1"><Label>Mode</Label><Select value={payMode} onValueChange={setPayMode}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="BANK_TRANSFER">Bank Transfer</SelectItem><SelectItem value="UPI">UPI</SelectItem><SelectItem value="CASH">Cash</SelectItem><SelectItem value="CHEQUE">Cheque</SelectItem></SelectContent></Select></div>
            </div>
            <div className="space-y-1"><Label>Reference #</Label><Input value={payRef} onChange={(e) => setPayRef(e.target.value)} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPayOpen(false)}>Cancel</Button>
            <Button disabled={isPending || !payPartyId || !payAmt} onClick={() => startTransition(async () => {
              const res = await recordSupplierPaymentAction({ outletId, supplierId: payPartyId, grnId: payGrnId === 'NONE' ? null : payGrnId, amountRupees: Number(payAmt), paymentMode: payMode, referenceNo: payRef });
              if (!res.ok) return void toast.error(res.error);
              toast.success('Payment recorded.');
              setPayOpen(false);
              router.refresh();
            })}>Record</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
