'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { HugeiconsIcon } from '@hugeicons/react';
import { Delete02Icon, PlusSignIcon } from '@hugeicons/core-free-icons';
import { updateBillingSettingsAction } from '@/app/actions/billing-actions';
import {
  isServiceChargeLabel,
  renderSampleInvoiceNumber,
  renderWorstCaseInvoiceNumber,
  validateInvoiceTemplateRule46,
  type CustomChargeTemplate,
} from '@/lib/billing-validation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export interface BillingSettingsView {
  outletId: string;
  gstRegistrationType: 'REGULAR' | 'COMPOSITION' | 'UNREGISTERED';
  specifiedPremises18pct: boolean;
  taxPricingMode: 'INCLUSIVE' | 'EXCLUSIVE';
  roundingMode: 'NEAREST_WHOLE' | 'NONE';
  discountBase: 'PRE_TAX' | 'POST_TAX';
  invoiceNumberTemplate: string;
  kotPrefix: string;
  kotDailyReset: boolean;
  kotCopies: number;
  kdsWarningMinutes: number;
  kdsOverdueMinutes: number;
  defaultCreditTermDays: number;
  blockOverdueCredit: boolean;
  upiVpa: string;
  upiPayeeName: string;
  receiptHeader: string;
  receiptFooter: string;
  printUpiQr: boolean;
  autoPrintKot: boolean;
  autoPrintBill: boolean;
  receiptShowHsn: boolean;
  receiptShowBreakup: boolean;
  billCopies: number;
  kotShowGuestName: boolean;
  requireVoidReason: boolean;
  inventoryMode?: 'DISABLED' | 'SIMPLE_STOCK' | 'TRACKED';
  inventoryDeductionMode?: 'ON_SALE_ASYNC' | 'EOD_THEORETICAL' | 'MANUAL_AUDIT_ONLY';
  autoUnavailableOnZeroStock?: boolean;
  inventoryBlindCount?: boolean;
  inventoryAllowNegativeStock?: boolean;
  customCharges: CustomChargeTemplate[];
}

export function BillingClient({ initial }: { initial: BillingSettingsView }) {
  const router = useRouter();
  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);

  const tplErr = validateInvoiceTemplateRule46(form.invoiceNumberTemplate, 16);
  const tplSample = renderSampleInvoiceNumber(form.invoiceNumberTemplate);
  const tplWorstLen = renderWorstCaseInvoiceNumber(form.invoiceNumberTemplate).length;
  const kdsErr =
    form.kdsOverdueMinutes < form.kdsWarningMinutes
      ? 'Overdue threshold must be greater than or equal to warning threshold.'
      : null;

  function addCharge() {
    const id = `chg_${Date.now()}`;
    setForm((prev) => ({
      ...prev,
      customCharges: [
        ...prev.customCharges,
        {
          id,
          label: '',
          rate_type: 'PERCENT_BPS',
          rate_value: 500,
          is_voluntary: true,
          is_taxable: false,
          default_applied: false,
          channels: ['DINE_IN'],
          is_active: true,
        },
      ],
    }));
  }

  function updateCharge(idx: number, patch: Partial<CustomChargeTemplate>) {
    setForm((prev) => {
      const next = prev.customCharges.map((c, i) => {
        if (i !== idx) return c;
        const merged: CustomChargeTemplate = { ...c, ...patch };
        if (isServiceChargeLabel(merged.label) || merged.is_voluntary) {
          merged.is_voluntary = true;
          merged.default_applied = false;
          merged.is_taxable = false;
        }
        return merged;
      });
      return { ...prev, customCharges: next };
    });
  }

  function removeCharge(idx: number) {
    setForm((prev) => ({
      ...prev,
      customCharges: prev.customCharges.filter((_, i) => i !== idx),
    }));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (tplErr) return void toast.error(tplErr);
    if (kdsErr) return void toast.error(kdsErr);
    setSaving(true);
    const {
      inventoryMode: _im,
      inventoryDeductionMode: _idm,
      autoUnavailableOnZeroStock: _au,
      inventoryBlindCount: _ibc,
      inventoryAllowNegativeStock: _ians,
      ...billingPayload
    } = form;
    const res = await updateBillingSettingsAction(billingPayload);
    setSaving(false);
    if (!res.ok) return void toast.error(res.error);
    toast.success(res.message ?? 'Saved.');
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-6">
      <Tabs defaultValue="essentials" className="space-y-4">
        <TabsList className="flex-wrap">
          <TabsTrigger value="essentials">GST &amp; Essentials</TabsTrigger>
          <TabsTrigger value="receipts">Receipts &amp; KOT</TabsTrigger>
          <TabsTrigger value="charges">Charges &amp; Credit</TabsTrigger>
          <TabsTrigger value="inventory">Inventory &amp; KDS</TabsTrigger>
        </TabsList>

        <TabsContent value="essentials" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>GST &amp; Calculation</CardTitle>
              <CardDescription>
                Core fiscal rules enforced across cloud reports and offline billing terminals.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>GST Registration</Label>
                  <Select
                    value={form.gstRegistrationType}
                    onValueChange={(v) =>
                      setForm({
                        ...form,
                        gstRegistrationType: v as BillingSettingsView['gstRegistrationType'],
                      })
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
                  <Label>Discount Base</Label>
                  <Select
                    value={form.discountBase}
                    onValueChange={(v) =>
                      setForm({ ...form, discountBase: v as BillingSettingsView['discountBase'] })
                    }
                  >
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="PRE_TAX">Pre-tax (standard GST rule)</SelectItem>
                      <SelectItem value="POST_TAX">Post-tax</SelectItem>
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
                <div className="space-y-2 sm:col-span-2">
                  <Label>Invoice Number Template</Label>
                  <Input
                    value={form.invoiceNumberTemplate}
                    onChange={(e) => setForm({ ...form, invoiceNumberTemplate: e.target.value })}
                    maxLength={24}
                  />
                  <p className={`text-xs ${tplErr ? 'text-destructive' : 'text-muted-foreground'}`}>
                    {tplErr
                      ? tplErr
                      : `Preview: ${tplSample} (${tplWorstLen}/16 chars max under CGST Rule 46(b))`}
                  </p>
                </div>
                <div className="space-y-2">
                  <Label>UPI ID (for bill QR)</Label>
                  <Input
                    value={form.upiVpa}
                    onChange={(e) => setForm({ ...form, upiVpa: e.target.value })}
                    placeholder="name@bank"
                  />
                </div>
                <div className="space-y-2">
                  <Label>UPI Payee Name</Label>
                  <Input
                    value={form.upiPayeeName}
                    onChange={(e) => setForm({ ...form, upiPayeeName: e.target.value })}
                  />
                </div>
              </div>

              <label className="flex items-center justify-between gap-4 rounded-md border p-3 text-sm">
                <div>
                  <div className="font-medium">Specified Premises (Hotel tariff &gt; ₹7,500)</div>
                  <div className="text-xs text-muted-foreground">
                    Marks restaurant supplies as eligible for 18% GST with ITC under Indian GST rules.
                  </div>
                </div>
                <Switch
                  checked={form.specifiedPremises18pct}
                  onCheckedChange={(v) => setForm({ ...form, specifiedPremises18pct: v })}
                />
              </label>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="receipts" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Receipts, KOT &amp; Independent Printing</CardTitle>
              <CardDescription>
                KOT printing and customer bill printing are strictly decoupled—enable only what your kitchen needs.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-3">
                <div className="space-y-2">
                  <Label>KOT Prefix</Label>
                  <Input
                    value={form.kotPrefix}
                    onChange={(e) => setForm({ ...form, kotPrefix: e.target.value.toUpperCase() })}
                    maxLength={8}
                    placeholder="K"
                  />
                </div>
                <div className="space-y-2">
                  <Label>Bill Copies (1–3)</Label>
                  <Input
                    type="number"
                    min={1}
                    max={3}
                    value={form.billCopies}
                    onChange={(e) =>
                      setForm({ ...form, billCopies: Math.min(3, Math.max(1, Number(e.target.value) || 1)) })
                    }
                  />
                </div>
                <div className="space-y-2">
                  <Label>KOT Copies (1–2)</Label>
                  <Input
                    type="number"
                    min={1}
                    max={2}
                    value={form.kotCopies}
                    onChange={(e) =>
                      setForm({ ...form, kotCopies: Math.min(2, Math.max(1, Number(e.target.value) || 1)) })
                    }
                  />
                </div>
              </div>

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
                    ['autoPrintKot', 'Auto-print KOT when firing'],
                    ['autoPrintBill', 'Auto-print bill on settle (decoupled from KOT)'],
                    ['kotDailyReset', 'Reset KOT numbering daily at business cutoff'],
                    ['kotShowGuestName', 'Print guest name on KOT'],
                    ['printUpiQr', 'Print dynamic UPI QR on bill'],
                    ['receiptShowHsn', 'Show HSN / SAC codes on bill'],
                    ['receiptShowBreakup', 'Show CGST / SGST breakup on bill'],
                    ['requireVoidReason', 'Require reason for voided items'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm">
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
        </TabsContent>

        <TabsContent value="charges" className="space-y-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-4">
              <div className="space-y-1">
                <CardTitle>Additional &amp; Voluntary Charges</CardTitle>
                <CardDescription>
                  Under CCPA / Delhi HC guidelines, any Service Charge must remain optional (voluntary),
                  never auto-applied, and excluded from GST.
                </CardDescription>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={addCharge}>
                <HugeiconsIcon icon={PlusSignIcon} className="size-4" />
                Add Charge
              </Button>
            </CardHeader>
            <CardContent>
              {form.customCharges.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  No custom charges configured.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <Table className="table-fixed">
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-[220px]">Label</TableHead>
                        <TableHead className="w-[140px]">Type</TableHead>
                        <TableHead className="w-[110px]">Value</TableHead>
                        <TableHead className="w-[96px] text-center">Optional</TableHead>
                        <TableHead className="w-[96px] text-center">Auto-Apply</TableHead>
                        <TableHead className="w-[90px] text-center">GST</TableHead>
                        <TableHead className="w-[56px] text-center">Action</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {form.customCharges.map((chg, idx) => {
                        const lockedSvc = isServiceChargeLabel(chg.label);
                        const displayVal = String(chg.rate_value / 100);
                        return (
                          <TableRow key={chg.id}>
                            <TableCell>
                              <Input
                                value={chg.label}
                                placeholder="e.g. Service Charge"
                                maxLength={48}
                                onChange={(e) => updateCharge(idx, { label: e.target.value })}
                              />
                            </TableCell>
                            <TableCell>
                              <Select
                                value={chg.rate_type}
                                onValueChange={(v) =>
                                  updateCharge(idx, {
                                    rate_type: v as CustomChargeTemplate['rate_type'],
                                  })
                                }
                              >
                                <SelectTrigger><SelectValue /></SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="PERCENT_BPS">Percent (%)</SelectItem>
                                  <SelectItem value="FLAT_MINOR">Flat (₹)</SelectItem>
                                </SelectContent>
                              </Select>
                            </TableCell>
                            <TableCell>
                              <Input
                                type="number"
                                min={0}
                                step="0.01"
                                value={displayVal}
                                onChange={(e) => {
                                  const n = Number(e.target.value);
                                  updateCharge(idx, {
                                    rate_value: Number.isFinite(n) ? Math.max(0, Math.round(n * 100)) : 0,
                                  });
                                }}
                              />
                            </TableCell>
                            <TableCell className="text-center">
                              <Switch
                                checked={chg.is_voluntary}
                                disabled={lockedSvc}
                                onCheckedChange={(v) => updateCharge(idx, { is_voluntary: v })}
                                aria-label="Optional voluntary charge"
                              />
                            </TableCell>
                            <TableCell className="text-center">
                              <Switch
                                checked={chg.default_applied}
                                disabled={chg.is_voluntary || lockedSvc}
                                onCheckedChange={(v) => updateCharge(idx, { default_applied: v })}
                                aria-label="Auto apply charge"
                              />
                            </TableCell>
                            <TableCell className="text-center">
                              <Switch
                                checked={chg.is_taxable}
                                disabled={chg.is_voluntary || lockedSvc}
                                onCheckedChange={(v) => updateCharge(idx, { is_taxable: v })}
                                aria-label="Apply GST to charge"
                              />
                            </TableCell>
                            <TableCell className="text-center">
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                aria-label={`Remove ${chg.label || 'charge'}`}
                                onClick={() => removeCharge(idx)}
                              >
                                <HugeiconsIcon icon={Delete02Icon} className="size-4 text-destructive" />
                              </Button>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>House Credit (Khata)</CardTitle>
              <CardDescription>Default terms for guests with house credit enabled.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>Default Credit Term (days)</Label>
                <Input
                  type="number"
                  min={0}
                  max={365}
                  value={form.defaultCreditTermDays}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      defaultCreditTermDays: Math.min(365, Math.max(0, Number(e.target.value) || 0)),
                    })
                  }
                />
              </div>
              <label className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm">
                <span>Block new credit bills if overdue</span>
                <Switch
                  checked={form.blockOverdueCredit}
                  onCheckedChange={(v) => setForm({ ...form, blockOverdueCredit: v })}
                />
              </label>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="inventory" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Kitchen Display SLA Timers</CardTitle>
              <CardDescription>
                Controls color-coded warning and overdue indicators on POS Kitchen Pass tickets.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>Warning after (minutes)</Label>
                  <Input
                    type="number"
                    min={1}
                    max={240}
                    value={form.kdsWarningMinutes}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        kdsWarningMinutes: Math.min(240, Math.max(1, Number(e.target.value) || 1)),
                      })
                    }
                  />
                </div>
                <div className="space-y-2">
                  <Label>Overdue after (minutes)</Label>
                  <Input
                    type="number"
                    min={1}
                    max={360}
                    value={form.kdsOverdueMinutes}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        kdsOverdueMinutes: Math.min(360, Math.max(1, Number(e.target.value) || 1)),
                      })
                    }
                  />
                </div>
              </div>
              {kdsErr && <p className="text-xs text-destructive">{kdsErr}</p>}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Inventory &amp; Supply Chain Settings</CardTitle>
              <CardDescription>
                All 36 inventory controls (tracking mode, deduction timing, costing, PO approvals,
                indents, transfers, audits, expiry &amp; document series) now live in one dedicated page.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center justify-between gap-4">
              <div className="text-sm text-muted-foreground">
                Current mode: <span className="font-medium text-foreground">{form.inventoryMode}</span>
              </div>
              <Button asChild variant="outline" size="sm">
                <Link href="/inventory/settings">Open Inventory Settings</Link>
              </Button>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Button type="submit" disabled={saving || Boolean(tplErr) || Boolean(kdsErr)}>
        {saving ? 'Saving…' : 'Save & sync billing settings'}
      </Button>
    </form>
  );
}
