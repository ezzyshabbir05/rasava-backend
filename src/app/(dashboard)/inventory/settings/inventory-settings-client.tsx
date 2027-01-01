'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { updateInventorySettingsAction } from '@/app/actions/inventory-settings-actions';
import {
  OWNERSHIP_PRESETS,
  type FullInventorySettingsView,
  type InventoryDocType,
} from '@/lib/inventory-settings';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

const DOC_LABELS: Record<InventoryDocType, string> = {
  PO: 'Purchase Order',
  GRN: 'Goods Receipt (GRN)',
  PRET: 'Purchase Return',
  IND: 'Indent / Request',
  TRF: 'Internal Transfer',
  RMS: 'Raw Material Sale',
  RMSR: 'Raw Material Sale Return',
  CONV: 'Stock Conversion',
  SC: 'Stock Audit / Count',
  PB: 'Production Batch',
};

export function InventorySettingsClient({
  initial,
  otherOutlets,
}: {
  initial: FullInventorySettingsView;
  otherOutlets: Array<{ id: string; tradeName: string; ownershipType: string }>;
}) {
  const [form, setForm] = useState<FullInventorySettingsView>(initial);
  const [areasText, setAreasText] = useState(initial.inventoryDefaultStorageAreas.join(', '));
  const [isPending, startTransition] = useTransition();

  const patchCfg = <K extends keyof FullInventorySettingsView['config']>(
    key: K,
    val: FullInventorySettingsView['config'][K],
  ) => setForm((prev) => ({ ...prev, config: { ...prev.config, [key]: val } }));

  const ownershipMeta = OWNERSHIP_PRESETS[form.ownershipType] ?? OWNERSHIP_PRESETS.INDEPENDENT;

  function save() {
    const areas = areasText.split(',').map((s) => s.trim()).filter(Boolean);
    if (areas.length === 0) return void toast.error('Provide at least one storage area.');
    startTransition(async () => {
      const res = await updateInventorySettingsAction({
        outletId: form.outletId,
        inventoryMode: form.inventoryMode,
        inventoryDeductionMode: form.inventoryDeductionMode,
        autoUnavailableOnZeroStock: form.autoUnavailableOnZeroStock,
        inventoryAllowNegativeStock: form.inventoryAllowNegativeStock,
        inventoryBlindCount: form.inventoryBlindCount,
        inventoryDefaultStorageAreas: areas,
        priceAlertThresholdBps: form.priceAlertThresholdBps,
        config: form.config,
      });
      if (!res.ok) return void toast.error(res.error);
      toast.success(res.message ?? 'Saved.');
    });
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <CardTitle className="text-base">{ownershipMeta.label}</CardTitle>
              <Badge variant="secondary">{ownershipMeta.shortLabel}</Badge>
            </div>
            <CardDescription>{ownershipMeta.description}</CardDescription>
          </div>
          <Button asChild variant="outline" size="sm">
            <Link href="/settings/outlet">Change Ownership Type</Link>
          </Button>
        </CardHeader>
      </Card>

      <Tabs defaultValue="tracking" className="space-y-4">
        <TabsList className="flex-wrap">
          <TabsTrigger value="tracking">Tracking &amp; Deduction</TabsTrigger>
          <TabsTrigger value="costing">Safety &amp; Costing</TabsTrigger>
          <TabsTrigger value="purchasing">PO &amp; GRN</TabsTrigger>
          <TabsTrigger value="supply">Indents &amp; Transfers</TabsTrigger>
          <TabsTrigger value="audits">Wastage &amp; Audits</TabsTrigger>
          <TabsTrigger value="series">Storage, Expiry &amp; Series</TabsTrigger>
        </TabsList>

        <TabsContent value="tracking">
          <Card>
            <CardHeader><CardTitle>Tracking &amp; Deduction (6 controls)</CardTitle></CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1">
                <Label>Inventory Mode</Label>
                <Select value={form.inventoryMode} onValueChange={(v) => setForm({ ...form, inventoryMode: v as FullInventorySettingsView['inventoryMode'] })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="DISABLED">Disabled</SelectItem>
                    <SelectItem value="SIMPLE_STOCK">Simple Stock (direct items)</SelectItem>
                    <SelectItem value="TRACKED">Full Tracked (BOM, batches, procurement)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Deduction Timing</Label>
                <Select value={form.inventoryDeductionMode} onValueChange={(v) => setForm({ ...form, inventoryDeductionMode: v as FullInventorySettingsView['inventoryDeductionMode'] })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ON_SALE_ASYNC">On sale (real-time async)</SelectItem>
                    <SelectItem value="EOD_THEORETICAL">End-of-day theoretical</SelectItem>
                    <SelectItem value="MANUAL_AUDIT_ONLY">Manual audit only</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Deduct Trigger on POS</Label>
                <Select value={form.config.deductOnKotOrBill} onValueChange={(v) => patchCfg('deductOnKotOrBill', v as 'ON_BILL' | 'ON_SETTLE' | 'ON_KOT')}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ON_SETTLE">On invoice settlement</SelectItem>
                    <SelectItem value="ON_BILL">On bill generation</SelectItem>
                    <SelectItem value="ON_KOT">On KOT fire</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2 sm:col-span-2 grid gap-3 sm:grid-cols-3">
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Auto-deduct sub-recipes</span><Switch checked={form.config.autoDeductSubRecipes} onCheckedChange={(v) => patchCfg('autoDeductSubRecipes', v)} /></label>
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Auto-deduct add-on recipes</span><Switch checked={form.config.autoDeductAddonRecipes} onCheckedChange={(v) => patchCfg('autoDeductAddonRecipes', v)} /></label>
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Auto-86 dish at zero stock</span><Switch checked={form.autoUnavailableOnZeroStock} onCheckedChange={(v) => setForm({ ...form, autoUnavailableOnZeroStock: v })} /></label>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="costing">
          <Card>
            <CardHeader><CardTitle>Stock Safety &amp; Costing (6 controls)</CardTitle></CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1">
                <Label>Costing Method</Label>
                <Select value={form.config.costingMethod} onValueChange={(v) => patchCfg('costingMethod', v as 'WEIGHTED_AVG' | 'FIFO' | 'LAST_PURCHASE')}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="WEIGHTED_AVG">Weighted Average</SelectItem>
                    <SelectItem value="FIFO">FIFO (Batch cost)</SelectItem>
                    <SelectItem value="LAST_PURCHASE">Last Purchase Price</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Rounding Precision (decimals)</Label>
                <Select value={String(form.config.roundOffPrecisionDecimals)} onValueChange={(v) => patchCfg('roundOffPrecisionDecimals', Number(v) === 3 ? 3 : 2)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="2">2 decimals</SelectItem>
                    <SelectItem value="3">3 decimals</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="sm:col-span-2 grid gap-3 sm:grid-cols-2">
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Allow negative stock on POS sales</span><Switch checked={form.inventoryAllowNegativeStock} onCheckedChange={(v) => setForm({ ...form, inventoryAllowNegativeStock: v })} /></label>
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Block negative back-office moves</span><Switch checked={form.config.blockNegativeBackofficeMoves} onCheckedChange={(v) => patchCfg('blockNegativeBackofficeMoves', v)} /></label>
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Include GST in item cost (non-ITC 5%)</span><Switch checked={form.config.includeGstInCost} onCheckedChange={(v) => patchCfg('includeGstInCost', v)} /></label>
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Capitalize freight into landed cost</span><Switch checked={form.config.includeFreightInLandedCost} onCheckedChange={(v) => patchCfg('includeFreightInLandedCost', v)} /></label>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="purchasing">
          <Card>
            <CardHeader><CardTitle>Purchasing, PO &amp; GRN (7 controls)</CardTitle></CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1"><Label>PO Approval Threshold (₹)</Label><Input type="number" min={0} value={form.config.poApprovalThresholdMinor / 100} onChange={(e) => patchCfg('poApprovalThresholdMinor', Math.round((Number(e.target.value) || 0) * 100))} /></div>
              <div className="space-y-1"><Label>Allow Over-Receipt vs PO (%)</Label><Input type="number" min={0} max={50} value={form.config.allowOverReceiptPct} onChange={(e) => patchCfg('allowOverReceiptPct', Math.min(50, Math.max(0, Number(e.target.value) || 0)))} /></div>
              <div className="space-y-1"><Label>Price Spike Alert Threshold (%)</Label><Input type="number" min={0} max={100} value={form.priceAlertThresholdBps / 100} onChange={(e) => setForm({ ...form, priceAlertThresholdBps: Math.round((Number(e.target.value) || 0) * 100) })} /></div>
              <div className="space-y-1"><Label>Default Supplier Credit Days</Label><Input type="number" min={0} max={365} value={form.config.defaultCreditDays} onChange={(e) => patchCfg('defaultCreditDays', Math.min(365, Math.max(0, Number(e.target.value) || 0)))} /></div>
              <div className="sm:col-span-2 grid gap-3 sm:grid-cols-3">
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Require PO approval</span><Switch checked={form.config.requirePoApproval} onCheckedChange={(v) => patchCfg('requirePoApproval', v)} /></label>
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Allow direct purchase (no PO)</span><Switch checked={form.config.allowDirectPurchaseWithoutPo} onCheckedChange={(v) => patchCfg('allowDirectPurchaseWithoutPo', v)} /></label>
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Require supplier invoice # on GRN</span><Switch checked={form.config.requireSupplierInvoiceRef} onCheckedChange={(v) => patchCfg('requireSupplierInvoiceRef', v)} /></label>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="supply">
          <Card>
            <CardHeader><CardTitle>Indents, Transfers &amp; Raw Sales (6 controls)</CardTitle></CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1">
                <Label>Default Central Kitchen Outlet</Label>
                <Select value={form.config.defaultCentralKitchenOutletId ?? 'NONE'} onValueChange={(v) => patchCfg('defaultCentralKitchenOutletId', v === 'NONE' ? null : v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="NONE">None</SelectItem>
                    {otherOutlets.map((o) => <SelectItem key={o.id} value={o.id}>{o.tradeName} ({o.ownershipType})</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Inter-Outlet Transfer Pricing</Label>
                <Select value={form.config.transferPricingMode} onValueChange={(v) => patchCfg('transferPricingMode', v as 'COST' | 'COST_PLUS_PCT' | 'SELLING_PRICE')}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="COST">At Cost</SelectItem>
                    <SelectItem value="COST_PLUS_PCT">Cost + Markup %</SelectItem>
                    <SelectItem value="SELLING_PRICE">Selling Price</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {form.config.transferPricingMode === 'COST_PLUS_PCT' && (
                <div className="space-y-1"><Label>Transfer Markup (%)</Label><Input type="number" min={0} max={100} value={form.config.transferMarkupPct} onChange={(e) => patchCfg('transferMarkupPct', Math.min(100, Math.max(0, Number(e.target.value) || 0)))} /></div>
              )}
              <div className="sm:col-span-2 grid gap-3 sm:grid-cols-3">
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Enable Indents</span><Switch checked={form.config.enableIndents} onCheckedChange={(v) => patchCfg('enableIndents', v)} /></label>
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Require indent approval</span><Switch checked={form.config.requireIndentApproval} onCheckedChange={(v) => patchCfg('requireIndentApproval', v)} /></label>
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Allow Raw Material Sales</span><Switch checked={form.config.allowRawMaterialSales} onCheckedChange={(v) => patchCfg('allowRawMaterialSales', v)} /></label>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="audits">
          <Card>
            <CardHeader><CardTitle>Wastage, Conversion &amp; Audits (6 controls)</CardTitle></CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1"><Label>Require Wastage Approval Above (₹)</Label><Input type="number" min={0} value={form.config.requireWastageApprovalAboveMinor / 100} onChange={(e) => patchCfg('requireWastageApprovalAboveMinor', Math.round((Number(e.target.value) || 0) * 100))} /></div>
              <div className="space-y-1"><Label>Freeze Transactions Before Date (Period Lock)</Label><Input type="date" value={form.config.freezeTransactionsBeforeDate ?? ''} onChange={(e) => patchCfg('freezeTransactionsBeforeDate', e.target.value || null)} /></div>
              <div className="sm:col-span-2 grid gap-3 sm:grid-cols-2">
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Require wastage reason</span><Switch checked={form.config.requireWastageReason} onCheckedChange={(v) => patchCfg('requireWastageReason', v)} /></label>
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Enable Staff Meal tracking</span><Switch checked={form.config.enableStaffMealTracking} onCheckedChange={(v) => patchCfg('enableStaffMealTracking', v)} /></label>
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Blind physical stock count</span><Switch checked={form.inventoryBlindCount} onCheckedChange={(v) => setForm({ ...form, inventoryBlindCount: v })} /></label>
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Require daily closing stock check</span><Switch checked={form.config.requireClosingStockDaily} onCheckedChange={(v) => patchCfg('requireClosingStockDaily', v)} /></label>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="series">
          <Card>
            <CardHeader><CardTitle>Storage Areas, Expiry &amp; Document Series (5 controls)</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1">
                <Label>Storage Areas (comma-separated)</Label>
                <Input value={areasText} onChange={(e) => setAreasText(e.target.value)} />
              </div>
              <div className="grid gap-4 sm:grid-cols-3">
                <div className="space-y-1"><Label>Expiry Warning (days)</Label><Input type="number" min={1} max={90} value={form.config.expiryWarningDays} onChange={(e) => patchCfg('expiryWarningDays', Math.min(90, Math.max(1, Number(e.target.value) || 7)))} /></div>
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Track expiry by default</span><Switch checked={form.config.trackExpiryDefault} onCheckedChange={(v) => patchCfg('trackExpiryDefault', v)} /></label>
                <label className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm"><span>Skip expired FEFO batches</span><Switch checked={form.config.blockExpiredBatchUsage} onCheckedChange={(v) => patchCfg('blockExpiredBatchUsage', v)} /></label>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                {(Object.keys(DOC_LABELS) as InventoryDocType[]).map((docKey) => (
                  <div key={docKey} className="space-y-1">
                    <Label className="text-xs">{DOC_LABELS[docKey]}</Label>
                    <Input
                      value={form.config.docNumberTemplates[docKey]}
                      onChange={(e) =>
                        patchCfg('docNumberTemplates', {
                          ...form.config.docNumberTemplates,
                          [docKey]: e.target.value,
                        })
                      }
                      className="font-mono text-xs"
                    />
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Button disabled={isPending} onClick={save}>{isPending ? 'Saving…' : 'Save & Sync Inventory Settings'}</Button>
    </div>
  );
}
