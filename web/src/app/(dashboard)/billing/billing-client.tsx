'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { updateBillingSettingsAction } from '@/app/actions/billing-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export interface BillingSettingsView {
  outletId: string;
  gstRegistrationType: 'REGULAR' | 'COMPOSITION' | 'UNREGISTERED';
  taxPricingMode: 'INCLUSIVE' | 'EXCLUSIVE';
  roundingMode: 'NEAREST_WHOLE' | 'NONE';
  discountBase: 'PRE_TAX' | 'POST_TAX';
  invoiceNumberTemplate: string;
  kotPrefix: string;
  upiVpa: string;
  upiPayeeName: string;
  receiptHeader: string;
  receiptFooter: string;
  printUpiQr: boolean;
  autoPrintKot: boolean;
  autoPrintBill: boolean;
  requireVoidReason: boolean;
}

export function BillingClient({ initial }: { initial: BillingSettingsView }) {
  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    const res = await updateBillingSettingsAction(form);
    setSaving(false);
    if (!res.ok) return void toast.error(res.error);
    toast.success(res.message ?? 'Saved.');
  }

  return (
    <form onSubmit={onSubmit} className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">GST &amp; Calculation</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label>GST Registration</Label>
            <Select
              value={form.gstRegistrationType}
              onValueChange={(v) =>
                setForm({ ...form, gstRegistrationType: v as BillingSettingsView['gstRegistrationType'] })
              }
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="REGULAR">Regular GST (Tax Invoice)</SelectItem>
                <SelectItem value="COMPOSITION">Composition (Bill of Supply)</SelectItem>
                <SelectItem value="UNREGISTERED">Unregistered (Bill of Supply)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Menu Tax Mode</Label>
            <Select
              value={form.taxPricingMode}
              onValueChange={(v) =>
                setForm({ ...form, taxPricingMode: v as BillingSettingsView['taxPricingMode'] })
              }
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="EXCLUSIVE">Exclusive (Tax added on top)</SelectItem>
                <SelectItem value="INCLUSIVE">Inclusive (Tax inside price)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Rounding Mode</Label>
            <Select
              value={form.roundingMode}
              onValueChange={(v) =>
                setForm({ ...form, roundingMode: v as BillingSettingsView['roundingMode'] })
              }
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="NEAREST_WHOLE">Nearest ₹1</SelectItem>
                <SelectItem value="NONE">Exact paise</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Invoice Number Template</Label>
            <Input
              value={form.invoiceNumberTemplate}
              onChange={(e) => setForm({ ...form, invoiceNumberTemplate: e.target.value })}
              maxLength={24}
            />
          </div>
          <div className="space-y-2">
            <Label>UPI ID (for bill QR)</Label>
            <Input
              value={form.upiVpa}
              onChange={(e) => setForm({ ...form, upiVpa: e.target.value })}
              placeholder="rasava@okhdfcbank"
            />
          </div>
          <div className="space-y-2">
            <Label>UPI Payee Name</Label>
            <Input
              value={form.upiPayeeName}
              onChange={(e) => setForm({ ...form, upiPayeeName: e.target.value })}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Receipts &amp; Printing</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>Receipt Header</Label>
              <Textarea
                value={form.receiptHeader}
                onChange={(e) => setForm({ ...form, receiptHeader: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label>Receipt Footer</Label>
              <Textarea
                value={form.receiptFooter}
                onChange={(e) => setForm({ ...form, receiptFooter: e.target.value })}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {(
              [
                ['printUpiQr', 'Print UPI QR on bill'],
                ['autoPrintKot', 'Auto-print KOT when firing'],
                ['autoPrintBill', 'Auto-print bill on settle'],
                ['requireVoidReason', 'Require reason for voided items'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex items-center justify-between rounded-md border p-3 text-sm">
                <span>{label}</span>
                <Switch
                  checked={form[key]}
                  onCheckedChange={(v) => setForm({ ...form, [key]: v })}
                />
              </label>
            ))}
          </div>
        </CardContent>
      </Card>

      <Button type="submit" disabled={saving}>
        {saving ? 'Saving…' : 'Save & sync billing settings'}
      </Button>
    </form>
  );
}
