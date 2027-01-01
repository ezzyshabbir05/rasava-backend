'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  bulkImportRawMaterialsAction,
  quickAdjustStockAction,
  toggleRawMaterialActiveAction,
  upsertRawMaterialAction,
} from '@/app/actions/inventory-master-actions';
import {
  COMMON_UNITS,
  formatCostPerUnit,
  formatUnitConversion,
  ITEM_CLASSES,
  toThousandths,
  type ItemClass,
} from '@/lib/inventory-settings';
import { formatINR, formatISTDateTime, formatQty } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';

export interface RawMaterialRow {
  id: string;
  sku: string | null;
  barcode: string | null;
  name: string;
  category: string;
  department: string | null;
  storageArea: string;
  itemClass: ItemClass;
  baseUnitCode: string;
  hsnCode: string | null;
  gstRateBps: number;
  prepYieldBps: number;
  shelfLifeDays: number | null;
  trackExpiry: boolean;
  minShelfLifeDays: number;
  preferredSupplierId: string | null;
  currentStockTh: number;
  parLevelTh: number;
  reorderLevelTh: number;
  avgUnitCostMp: number;
  isSellableRaw: boolean;
  notes: string;
  units: Array<{
    unitCode: string;
    factorToBaseTh: number;
    isPurchaseDefault: boolean;
    isRecipeDefault: boolean;
    isCountDefault: boolean;
  }>;
}

interface LedgerRow {
  id: string;
  inventoryItemId: string;
  movementType: string;
  unitCode: string;
  baseDeltaTh: number;
  totalCostMinor: number;
  notes: string;
  actorName: string;
  createdAt: string;
}

interface UnitDraft {
  unitCode: string;
  factor: string;
  isPurchaseDefault: boolean;
  isRecipeDefault: boolean;
  isCountDefault: boolean;
}

export function RawMaterialsClient({
  outletId,
  storageAreas,
  vendors,
  items,
  recentLedger,
}: {
  outletId: string;
  storageAreas: string[];
  vendors: Array<{ id: string; name: string }>;
  items: RawMaterialRow[];
  recentLedger: LedgerRow[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [query, setQuery] = useState('');
  const [classFilter, setClassFilter] = useState<string>('ALL');
  const [areaFilter, setAreaFilter] = useState<string>('ALL');

  const [editOpen, setEditOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>();
  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [category, setCategory] = useState('General');
  const [department, setDepartment] = useState('');
  const [storageArea, setStorageArea] = useState(storageAreas[0] ?? 'Dry Store');
  const [itemClass, setItemClass] = useState<ItemClass>('RAW');
  const [baseUnitCode, setBaseUnitCode] = useState('g');
  const [hsnCode, setHsnCode] = useState('');
  const [gstPct, setGstPct] = useState('0');
  const [prepYieldPct, setPrepYieldPct] = useState('100');
  const [trackExpiry, setTrackExpiry] = useState(false);
  const [shelfLifeDays, setShelfLifeDays] = useState('');
  const [preferredSupplierId, setPreferredSupplierId] = useState('NONE');
  const [parLevel, setParLevel] = useState('0');
  const [reorderLevel, setReorderLevel] = useState('0');
  const [openingQty, setOpeningQty] = useState('0');
  const [unitCostRupees, setUnitCostRupees] = useState('0');
  const [isSellableRaw, setIsSellableRaw] = useState(false);
  const [notes, setNotes] = useState('');
  const [units, setUnits] = useState<UnitDraft[]>([]);

  const [adjItem, setAdjItem] = useState<RawMaterialRow | null>(null);
  const [adjDir, setAdjDir] = useState<'ADD' | 'SUBTRACT'>('ADD');
  const [adjQty, setAdjQty] = useState('');
  const [adjUnit, setAdjUnit] = useState('');
  const [adjReason, setAdjReason] = useState('');

  const [ledgerItem, setLedgerItem] = useState<RawMaterialRow | null>(null);
  const [csvOpen, setCsvOpen] = useState(false);
  const [csvText, setCsvText] = useState('name,sku,category,storageArea,itemClass,baseUnitCode,reorderLevel,parLevel,gstPct\nTomatoes,RAW-TOM,Vegetables,Walk-in Cooler,RAW,g,5000,15000,0');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((i) => {
      if (classFilter !== 'ALL' && i.itemClass !== classFilter) return false;
      if (areaFilter !== 'ALL' && i.storageArea !== areaFilter) return false;
      if (!q) return true;
      return (
        i.name.toLowerCase().includes(q) ||
        i.category.toLowerCase().includes(q) ||
        (i.sku ?? '').toLowerCase().includes(q) ||
        (i.barcode ?? '').toLowerCase().includes(q)
      );
    });
  }, [items, query, classFilter, areaFilter]);

  const lowCount = useMemo(
    () => items.filter((i) => i.currentStockTh <= i.reorderLevelTh && i.reorderLevelTh > 0).length,
    [items],
  );
  const totalValueMinor = useMemo(
    () =>
      items.reduce(
        (sum, i) => sum + (i.currentStockTh > 0 ? Math.round((i.currentStockTh * i.avgUnitCostMp) / 1_000_000) : 0),
        0,
      ),
    [items],
  );

  function openNew() {
    setEditingId(undefined);
    setName('');
    setSku('');
    setBarcode('');
    setCategory('General');
    setDepartment('');
    setStorageArea(storageAreas[0] ?? 'Dry Store');
    setItemClass('RAW');
    setBaseUnitCode('g');
    setHsnCode('');
    setGstPct('0');
    setPrepYieldPct('100');
    setTrackExpiry(false);
    setShelfLifeDays('');
    setPreferredSupplierId('NONE');
    setParLevel('0');
    setReorderLevel('0');
    setOpeningQty('0');
    setUnitCostRupees('0');
    setIsSellableRaw(false);
    setNotes('');
    setUnits([{ unitCode: 'kg', factor: '1000', isPurchaseDefault: true, isRecipeDefault: false, isCountDefault: true }]);
    setEditOpen(true);
  }

  function openEdit(item: RawMaterialRow) {
    setEditingId(item.id);
    setName(item.name);
    setSku(item.sku ?? '');
    setBarcode(item.barcode ?? '');
    setCategory(item.category);
    setDepartment(item.department ?? '');
    setStorageArea(item.storageArea);
    setItemClass(item.itemClass);
    setBaseUnitCode(item.baseUnitCode);
    setHsnCode(item.hsnCode ?? '');
    setGstPct(String(item.gstRateBps / 100));
    setPrepYieldPct(String(item.prepYieldBps / 100));
    setTrackExpiry(item.trackExpiry);
    setShelfLifeDays(item.shelfLifeDays != null ? String(item.shelfLifeDays) : '');
    setPreferredSupplierId(item.preferredSupplierId ?? 'NONE');
    setParLevel(String(item.parLevelTh / 1000));
    setReorderLevel(String(item.reorderLevelTh / 1000));
    setOpeningQty('0');
    setUnitCostRupees(item.avgUnitCostMp > 0 ? String(item.avgUnitCostMp / 100_000) : '0');
    setIsSellableRaw(item.isSellableRaw);
    setNotes(item.notes);
    setUnits(
      item.units.map((u) => ({
        unitCode: u.unitCode,
        factor: String(u.factorToBaseTh / 1000),
        isPurchaseDefault: u.isPurchaseDefault,
        isRecipeDefault: u.isRecipeDefault,
        isCountDefault: u.isCountDefault,
      })),
    );
    setEditOpen(true);
  }

  function saveItem() {
    startTransition(async () => {
      const res = await upsertRawMaterialAction({
        outletId,
        id: editingId,
        name,
        sku: sku || null,
        barcode: barcode || null,
        category,
        department: department || null,
        storageArea,
        itemClass,
        baseUnitCode,
        hsnCode: hsnCode || null,
        gstRateBps: Math.round((Number(gstPct) || 0) * 100),
        prepYieldBps: Math.min(10_000, Math.max(1000, Math.round((Number(prepYieldPct) || 100) * 100))),
        trackExpiry,
        minShelfLifeDays: 0,
        shelfLifeDays: shelfLifeDays.trim() ? Math.max(0, Math.round(Number(shelfLifeDays) || 0)) : null,
        preferredSupplierId: preferredSupplierId === 'NONE' ? null : preferredSupplierId,
        parLevelTh: toThousandths(Number(parLevel) || 0),
        reorderLevelTh: toThousandths(Number(reorderLevel) || 0),
        openingStockQtyTh: editingId ? 0 : toThousandths(Number(openingQty) || 0),
        avgUnitCostMp: Math.round((Number(unitCostRupees) || 0) * 100_000),
        isSellableRaw,
        notes,
        units: units
          .filter((u) => u.unitCode.trim() && Number(u.factor) > 0)
          .map((u) => ({
            unitCode: u.unitCode.trim(),
            factorToBaseTh: toThousandths(Number(u.factor)),
            isPurchaseDefault: u.isPurchaseDefault,
            isRecipeDefault: u.isRecipeDefault,
            isCountDefault: u.isCountDefault,
          })),
      });
      if (!res.ok) return void toast.error(res.error);
      toast.success(res.message ?? 'Saved.');
      setEditOpen(false);
      router.refresh();
    });
  }

  function exportCsv() {
    const header = 'name,sku,category,storageArea,itemClass,baseUnitCode,currentStock,reorderLevel,parLevel,gstPct,hsnCode';
    const lines = items.map((i) =>
      [
        `"${i.name.replace(/"/g, '""')}"`,
        i.sku ?? '',
        `"${i.category.replace(/"/g, '""')}"`,
        `"${i.storageArea.replace(/"/g, '""')}"`,
        i.itemClass,
        i.baseUnitCode,
        i.currentStockTh / 1000,
        i.reorderLevelTh / 1000,
        i.parLevelTh / 1000,
        i.gstRateBps / 100,
        i.hsnCode ?? '',
      ].join(','),
    );
    const blob = new Blob([[header, ...lines].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'raw-materials.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  function parseCsvRows(text: string): string[][] {
    const out: string[][] = [];
    let row: string[] = [];
    let field = '';
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!;
      const next = text[i + 1];
      if (inQuotes) {
        if (ch === '"' && next === '"') {
          field += '"';
          i += 1;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field.trim());
        field = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(field.trim());
        if (row.some((c) => c.length > 0)) out.push(row);
        row = [];
        field = '';
        i += 1;
      } else if (ch === '\n' || ch === '\r') {
        row.push(field.trim());
        if (row.some((c) => c.length > 0)) out.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
    row.push(field.trim());
    if (row.some((c) => c.length > 0)) out.push(row);
    return out;
  }

  function submitCsvImport() {
    const parsed = parseCsvRows(csvText);
    if (parsed.length < 2) return void toast.error('Paste a CSV header plus at least one item row.');
    const headers = parsed[0]!.map((h) => h.trim().toLowerCase());
    const idxOf = (name: string, fallbackIdx: number) => {
      const found = headers.indexOf(name.toLowerCase());
      return found >= 0 ? found : fallbackIdx;
    };
    const hasCurrentStock = headers.includes('currentstock');
    const colShift = hasCurrentStock ? 1 : 0;

    const iName = idxOf('name', 0);
    const iSku = idxOf('sku', 1);
    const iCat = idxOf('category', 2);
    const iArea = idxOf('storagearea', 3);
    const iClass = idxOf('itemclass', 4);
    const iUnit = idxOf('baseunitcode', 5);
    const iReorder = idxOf('reorderlevel', 6 + colShift);
    const iPar = idxOf('parlevel', 7 + colShift);
    const iGst = idxOf('gstpct', 8 + colShift);
    const iHsn = idxOf('hsncode', 9 + colShift);

    const rows = parsed.slice(1).map((cols) => {
      const rawCls = (cols[iClass] ?? 'RAW').toUpperCase();
      const cls = ITEM_CLASSES.includes(rawCls as ItemClass) ? (rawCls as ItemClass) : 'RAW';
      return {
        name: cols[iName] ?? '',
        sku: cols[iSku] || undefined,
        category: cols[iCat] || 'General',
        storageArea: cols[iArea] || 'Dry Store',
        itemClass: cls,
        baseUnitCode: cols[iUnit] || 'g',
        reorderLevel: Number(cols[iReorder]) || 0,
        parLevel: Number(cols[iPar]) || 0,
        gstPct: Number(cols[iGst]) || 0,
        hsnCode: cols[iHsn] || undefined,
      };
    }).filter((r) => r.name);

    startTransition(async () => {
      const res = await bulkImportRawMaterialsAction({ outletId, rows });
      if (!res.ok) return void toast.error(res.error);
      toast.success(res.message ?? 'Imported.');
      setCsvOpen(false);
      router.refresh();
    });
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-xs font-medium text-muted-foreground">Active Items</CardTitle></CardHeader>
          <CardContent className="text-2xl font-semibold">{items.length}</CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-xs font-medium text-muted-foreground">Low Stock Items</CardTitle></CardHeader>
          <CardContent className={`text-2xl font-semibold ${lowCount > 0 ? 'text-destructive' : ''}`}>{lowCount}</CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-xs font-medium text-muted-foreground">Stock Valuation (Weighted Avg)</CardTitle></CardHeader>
          <CardContent className="text-2xl font-semibold">{formatINR(totalValueMinor)}</CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            placeholder="Search name, SKU, barcode…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-60"
          />
          <Select value={classFilter} onValueChange={setClassFilter}>
            <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All Classes</SelectItem>
              {ITEM_CLASSES.map((c) => <SelectItem key={c} value={c}>{c.replace('_', ' ')}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={areaFilter} onValueChange={setAreaFilter}>
            <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All Storage Areas</SelectItem>
              {storageAreas.map((a) => <SelectItem key={a} value={a}>{a}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={exportCsv}>Export CSV</Button>
          <Button variant="outline" size="sm" onClick={() => setCsvOpen(true)}>Import CSV</Button>
          <Button size="sm" onClick={openNew}>+ Add Raw Material</Button>
        </div>
      </div>

      <Card>
        <CardContent className="pt-4">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Item</TableHead>
                <TableHead>Class / Area</TableHead>
                <TableHead>Units</TableHead>
                <TableHead>On Hand</TableHead>
                <TableHead>Reorder / Par</TableHead>
                <TableHead>Avg Cost</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                <TableRow><TableCell colSpan={7} className="py-8 text-center text-muted-foreground">No raw materials found. Add your first item or import a CSV.</TableCell></TableRow>
              ) : filtered.map((item) => {
                const low = item.reorderLevelTh > 0 && item.currentStockTh <= item.reorderLevelTh;
                return (
                  <TableRow key={item.id}>
                    <TableCell>
                      <div className="font-medium">{item.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {item.category}{item.sku ? ` · ${item.sku}` : ''}{item.isSellableRaw ? ' · Sellable' : ''}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="mr-1">{item.itemClass}</Badge>
                      <div className="mt-1 text-xs text-muted-foreground">{item.storageArea}</div>
                    </TableCell>
                    <TableCell className="text-xs">
                      <div className="font-medium">Base: {item.baseUnitCode}</div>
                      {item.units.slice(0, 2).map((u) => (
                        <div key={u.unitCode} className="text-muted-foreground">
                          {formatUnitConversion(u.unitCode, u.factorToBaseTh, item.baseUnitCode)}
                        </div>
                      ))}
                    </TableCell>
                    <TableCell className={low ? 'font-semibold text-destructive' : 'font-medium'}>
                      {formatQty(item.currentStockTh, item.baseUnitCode)}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      <div>Min: {formatQty(item.reorderLevelTh, item.baseUnitCode)}</div>
                      <div>Par: {formatQty(item.parLevelTh, item.baseUnitCode)}</div>
                    </TableCell>
                    <TableCell className="text-xs">{formatCostPerUnit(item.avgUnitCostMp, item.baseUnitCode)}</TableCell>
                    <TableCell className="space-x-1 text-right">
                      <Button variant="ghost" size="sm" onClick={() => { setAdjItem(item); setAdjDir('ADD'); setAdjUnit(item.baseUnitCode); setAdjQty(''); setAdjReason(''); }}>Adjust</Button>
                      <Button variant="ghost" size="sm" onClick={() => setLedgerItem(item)}>Ledger</Button>
                      <Button variant="outline" size="sm" onClick={() => openEdit(item)}>Edit</Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Add / Edit Dialog */}
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingId ? 'Edit Raw Material' : 'Add Raw Material'}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1 sm:col-span-2">
              <Label>Name *</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Paneer, Basmati Rice, Makhani Gravy" />
            </div>
            <div className="space-y-1"><Label>SKU</Label><Input value={sku} onChange={(e) => setSku(e.target.value)} /></div>
            <div className="space-y-1"><Label>Barcode</Label><Input value={barcode} onChange={(e) => setBarcode(e.target.value)} /></div>
            <div className="space-y-1"><Label>Category</Label><Input value={category} onChange={(e) => setCategory(e.target.value)} /></div>
            <div className="space-y-1">
              <Label>Class</Label>
              <Select value={itemClass} onValueChange={(v) => setItemClass(v as ItemClass)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{ITEM_CLASSES.map((c) => <SelectItem key={c} value={c}>{c.replace('_', ' ')}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Storage Area</Label>
              <Select value={storageArea} onValueChange={setStorageArea}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{storageAreas.map((a) => <SelectItem key={a} value={a}>{a}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Base Consumption Unit</Label>
              <Select value={baseUnitCode} onValueChange={setBaseUnitCode}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{COMMON_UNITS.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1"><Label>HSN Code</Label><Input value={hsnCode} onChange={(e) => setHsnCode(e.target.value)} /></div>
            <div className="space-y-1"><Label>GST %</Label><Input type="number" step="0.5" value={gstPct} onChange={(e) => setGstPct(e.target.value)} /></div>
            <div className="space-y-1"><Label>Reorder Level ({baseUnitCode})</Label><Input type="number" value={reorderLevel} onChange={(e) => setReorderLevel(e.target.value)} /></div>
            <div className="space-y-1"><Label>Par Level ({baseUnitCode})</Label><Input type="number" value={parLevel} onChange={(e) => setParLevel(e.target.value)} /></div>
            {!editingId && (
              <div className="space-y-1"><Label>Opening Stock ({baseUnitCode})</Label><Input type="number" value={openingQty} onChange={(e) => setOpeningQty(e.target.value)} /></div>
            )}
            <div className="space-y-1"><Label>Unit Cost (₹ per {baseUnitCode})</Label><Input type="number" step="0.01" value={unitCostRupees} onChange={(e) => setUnitCostRupees(e.target.value)} /></div>
            <div className="space-y-1"><Label>Prep Yield %</Label><Input type="number" min="10" max="100" value={prepYieldPct} onChange={(e) => setPrepYieldPct(e.target.value)} /></div>
            <div className="space-y-1">
              <Label>Preferred Supplier</Label>
              <Select value={preferredSupplierId} onValueChange={setPreferredSupplierId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="NONE">None</SelectItem>
                  {vendors.map((v) => <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center justify-between rounded-md border p-2 text-sm">
              <span>Track Expiry / Batch</span>
              <Switch checked={trackExpiry} onCheckedChange={setTrackExpiry} />
            </div>
            {trackExpiry && (
              <div className="space-y-1"><Label>Shelf Life (days)</Label><Input type="number" value={shelfLifeDays} onChange={(e) => setShelfLifeDays(e.target.value)} /></div>
            )}
            <div className="flex items-center justify-between rounded-md border p-2 text-sm">
              <span>Sellable as Raw Material (B2B)</span>
              <Switch checked={isSellableRaw} onCheckedChange={setIsSellableRaw} />
            </div>
          </div>

          <div className="space-y-2 rounded-md border p-3">
            <div className="flex items-center justify-between">
              <Label>Multi-Unit Conversions (Bulk ↔ {baseUnitCode})</Label>
              <Button type="button" variant="outline" size="sm" onClick={() => setUnits((p) => [...p, { unitCode: 'box', factor: '1000', isPurchaseDefault: false, isRecipeDefault: false, isCountDefault: false }])}>
                + Add Unit
              </Button>
            </div>
            {units.map((u, idx) => (
              <div key={idx} className="grid grid-cols-12 items-center gap-2 text-xs">
                <Input className="col-span-3" placeholder="Unit (kg/bag)" value={u.unitCode} onChange={(e) => setUnits((p) => p.map((r, i) => i === idx ? { ...r, unitCode: e.target.value } : r))} />
                <Input className="col-span-3" type="number" placeholder={`in ${baseUnitCode}`} value={u.factor} onChange={(e) => setUnits((p) => p.map((r, i) => i === idx ? { ...r, factor: e.target.value } : r))} />
                <label className="col-span-2 flex items-center gap-1"><input type="checkbox" checked={u.isPurchaseDefault} onChange={(e) => setUnits((p) => p.map((r, i) => i === idx ? { ...r, isPurchaseDefault: e.target.checked } : r))} />Buy</label>
                <label className="col-span-2 flex items-center gap-1"><input type="checkbox" checked={u.isCountDefault} onChange={(e) => setUnits((p) => p.map((r, i) => i === idx ? { ...r, isCountDefault: e.target.checked } : r))} />Count</label>
                <Button type="button" variant="ghost" size="sm" className="col-span-2 text-destructive" onClick={() => setUnits((p) => p.filter((_, i) => i !== idx))}>Remove</Button>
              </div>
            ))}
          </div>

          <DialogFooter className="flex items-center justify-between gap-2">
            {editingId ? (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() =>
                  startTransition(async () => {
                    const res = await toggleRawMaterialActiveAction({ outletId, id: editingId, isActive: false });
                    if (!res.ok) return void toast.error(res.error);
                    toast.success('Archived.');
                    setEditOpen(false);
                    router.refresh();
                  })
                }
              >
                Archive
              </Button>
            ) : <span />}
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setEditOpen(false)}>Cancel</Button>
              <Button disabled={isPending || !name.trim()} onClick={saveItem}>{isPending ? 'Saving…' : 'Save Item'}</Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Quick Adjust Dialog */}
      <Dialog open={Boolean(adjItem)} onOpenChange={(o) => !o && setAdjItem(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Quick Stock Adjustment — {adjItem?.name}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-2">
              <Select value={adjDir} onValueChange={(v) => setAdjDir(v as 'ADD' | 'SUBTRACT')}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ADD">Add (+)</SelectItem>
                  <SelectItem value="SUBTRACT">Subtract (−)</SelectItem>
                </SelectContent>
              </Select>
              <Input type="number" step="0.01" placeholder="Qty" value={adjQty} onChange={(e) => setAdjQty(e.target.value)} />
              <Select value={adjUnit} onValueChange={setAdjUnit}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {adjItem && <SelectItem value={adjItem.baseUnitCode}>{adjItem.baseUnitCode}</SelectItem>}
                  {adjItem?.units.map((u) => <SelectItem key={u.unitCode} value={u.unitCode}>{u.unitCode}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Reason *</Label>
              <Input value={adjReason} onChange={(e) => setAdjReason(e.target.value)} placeholder="e.g. Found extra pack on shelf" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAdjItem(null)}>Cancel</Button>
            <Button
              disabled={isPending || !adjQty || !adjReason.trim()}
              onClick={() => {
                if (!adjItem) return;
                startTransition(async () => {
                  const res = await quickAdjustStockAction({
                    outletId,
                    inventoryItemId: adjItem.id,
                    direction: adjDir,
                    unitCode: adjUnit,
                    qty: Number(adjQty),
                    reason: adjReason,
                  });
                  if (!res.ok) return void toast.error(res.error);
                  toast.success(res.message ?? 'Adjusted.');
                  setAdjItem(null);
                  router.refresh();
                });
              }}
            >
              Post Adjustment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Ledger Drawer */}
      <Dialog open={Boolean(ledgerItem)} onOpenChange={(o) => !o && setLedgerItem(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader><DialogTitle>Recent Ledger — {ledgerItem?.name}</DialogTitle></DialogHeader>
          <Table>
            <TableHeader><TableRow><TableHead>When</TableHead><TableHead>Type</TableHead><TableHead>Delta</TableHead><TableHead>Cost</TableHead><TableHead>Notes</TableHead></TableRow></TableHeader>
            <TableBody>
              {recentLedger.filter((l) => l.inventoryItemId === ledgerItem?.id).length === 0 ? (
                <TableRow><TableCell colSpan={5} className="py-6 text-center text-muted-foreground">No recent movements.</TableCell></TableRow>
              ) : recentLedger.filter((l) => l.inventoryItemId === ledgerItem?.id).map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="text-xs">{formatISTDateTime(l.createdAt)}</TableCell>
                  <TableCell><Badge variant="outline">{l.movementType}</Badge></TableCell>
                  <TableCell className={l.baseDeltaTh < 0 ? 'text-destructive' : 'text-emerald-600'}>
                    {l.baseDeltaTh > 0 ? '+' : ''}{formatQty(l.baseDeltaTh, ledgerItem?.baseUnitCode)}
                  </TableCell>
                  <TableCell>{formatINR(l.totalCostMinor)}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{l.notes || l.actorName}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DialogContent>
      </Dialog>

      {/* Bulk CSV Import */}
      <Dialog open={csvOpen} onOpenChange={setCsvOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader><DialogTitle>Bulk Import Raw Materials (CSV)</DialogTitle></DialogHeader>
          <p className="text-xs text-muted-foreground">Columns: name, sku, category, storageArea, itemClass, baseUnitCode, reorderLevel, parLevel, gstPct, hsnCode</p>
          <Textarea rows={8} value={csvText} onChange={(e) => setCsvText(e.target.value)} className="font-mono text-xs" />
          <DialogFooter>
            <Button variant="outline" onClick={() => setCsvOpen(false)}>Cancel</Button>
            <Button disabled={isPending} onClick={submitCsvImport}>Import Rows</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
