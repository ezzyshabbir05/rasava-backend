'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  Add01Icon,
  ArrowLeft01Icon,
  Delete02Icon,
  SlidersHorizontalIcon,
} from '@hugeicons/core-free-icons';
import {
  createMenuItemAction,
  deleteMenuItemAction,
  updateMenuItemAction,
} from '@/app/actions/menu-actions';
import { parsePaiseFromRupees } from '@/lib/format';
import { formatWindowsSummary, type AvailabilityWindow } from '@/lib/menu-validation';
import { DietaryIcon } from '@/components/dietary-icon';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import { Separator } from '@/components/ui/separator';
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

const GST_SLABS = [
  { bps: 0, label: '0% (Exempt)' },
  { bps: 500, label: '5% GST' },
  { bps: 1200, label: '12% GST' },
  { bps: 1800, label: '18% GST' },
  { bps: 2800, label: '28% GST' },
];

type TaxModeValue = 'DEFAULT' | 'INCLUSIVE' | 'EXCLUSIVE';

function toTaxModeValue(val: boolean | null | undefined): TaxModeValue {
  if (val === true) return 'INCLUSIVE';
  if (val === false) return 'EXCLUSIVE';
  return 'DEFAULT';
}

function fromTaxModeValue(val: TaxModeValue): boolean | null {
  if (val === 'INCLUSIVE') return true;
  if (val === 'EXCLUSIVE') return false;
  return null;
}

export interface AddonLinkDraft {
  addonGroupId: string;
  minChoicesOverride: number | null;
  maxChoicesOverride: number | null;
  allowRepeatOverride: boolean | null;
}

interface VariationDraft {
  key: string;
  id?: string;
  templateId: string | null;
  department: string;
  name: string;
  shortCode: string;
  barcode: string;
  mrpRs: string;
  priceRs: string;
  packingRs: string;
  gstBps: string; // 'INHERIT' or numeric bps
  kitchenStation: string; // 'INHERIT' or station code
  scheduleId: string; // 'ALWAYS' or schedule uuid
  isDefault: boolean;
  isAvailable: boolean;
  addonLinks: AddonLinkDraft[];
}

export interface DishFormInitial {
  id: string;
  name: string;
  shortCode: string | null;
  kotPrintName?: string | null;
  barcode?: string | null;
  description: string;
  categoryId: string;
  dietaryType: 'VEG' | 'NON_VEG' | 'EGG';
  prepTimeMinutes?: number | null;
  allowDecimals?: boolean;
  basePriceMinor: number;
  mrpMinor: number | null;
  packingChargeMinor: number;
  packingChargeMode: 'PER_ITEM' | 'FLAT';
  gstRateBps: number;
  isTaxInclusive: boolean | null;
  hsnSacCode: string | null;
  kitchenStation: string;
  scheduleId?: string | null;
  directInventoryItemId?: string | null;
  isAvailable: boolean;
  isDiscountable: boolean;
  isOpenPrice?: boolean;
  hasVariations: boolean;
  variations: Array<{
    id: string;
    templateId?: string | null;
    department?: string | null;
    name: string;
    shortCode?: string | null;
    barcode?: string | null;
    mrpMinor?: number | null;
    priceMinor: number;
    packingChargeMinor?: number | null;
    gstRateBps?: number | null;
    kitchenStation?: string | null;
    scheduleId?: string | null;
    isDefault: boolean;
    isAvailable?: boolean;
    addonLinks?: AddonLinkDraft[];
  }>;
  addonLinks: AddonLinkDraft[];
}

function formatGroupRuleShort(g: {
  isRequired: boolean;
  minChoices?: number;
  maxChoices: number | null;
}) {
  const min = g.minChoices && g.minChoices > 0 ? g.minChoices : g.isRequired ? 1 : 0;
  if (min > 0 && g.maxChoices !== null && min === g.maxChoices) return `Pick ${min}`;
  if (min > 0 && g.maxChoices !== null) return `${min}–${g.maxChoices}`;
  if (min > 0) return `Min ${min}`;
  return g.maxChoices ? `Optional · Max ${g.maxChoices}` : 'Optional';
}

function hasRuleOverride(link: AddonLinkDraft): boolean {
  return (
    link.minChoicesOverride !== null ||
    link.maxChoicesOverride !== null ||
    link.allowRepeatOverride !== null
  );
}

export function DishForm({
  outletId,
  categories,
  stations,
  addonGroups,
  schedules = [],
  variationTemplates = [],
  inventoryItems = [],
  initial,
}: {
  outletId: string;
  categories: Array<{ id: string; name: string }>;
  stations: Array<{ id: string; code: string; name: string }>;
  addonGroups: Array<{
    id: string;
    name: string;
    isRequired: boolean;
    minChoices?: number;
    maxChoices: number | null;
    allowRepeat?: boolean;
  }>;
  schedules?: Array<{ id: string; name: string; windows: AvailabilityWindow[] }>;
  variationTemplates?: Array<{ id: string; department: string; name: string }>;
  inventoryItems?: Array<{ id: string; name: string; baseUnitCode: string }>;
  initial?: DishFormInitial;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const isEdit = Boolean(initial);

  const stationOptions = stations.some((s) => s.code === 'KITCHEN')
    ? stations
    : [{ id: 'default-kitchen', code: 'KITCHEN', name: 'Kitchen' }, ...stations];

  const [name, setName] = useState(initial?.name ?? '');
  const [shortCode, setShortCode] = useState(initial?.shortCode ?? '');
  const [kotPrintName, setKotPrintName] = useState(initial?.kotPrintName ?? '');
  const [barcode, setBarcode] = useState(initial?.barcode ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [categoryId, setCategoryId] = useState(initial?.categoryId ?? categories[0]?.id ?? '');
  const [dietaryType, setDietaryType] = useState<'VEG' | 'NON_VEG' | 'EGG'>(
    initial?.dietaryType ?? 'VEG',
  );
  const [prepTime, setPrepTime] = useState(
    initial?.prepTimeMinutes !== null && initial?.prepTimeMinutes !== undefined
      ? String(initial.prepTimeMinutes)
      : '',
  );
  const [allowDecimals, setAllowDecimals] = useState(initial?.allowDecimals ?? false);
  const [priceRs, setPriceRs] = useState(
    initial ? (Number(initial.basePriceMinor) / 100).toFixed(2) : '',
  );
  const [mrpRs, setMrpRs] = useState(
    initial?.mrpMinor !== null && initial?.mrpMinor !== undefined
      ? (Number(initial.mrpMinor) / 100).toFixed(2)
      : '',
  );
  const [packingRs, setPackingRs] = useState(
    initial && initial.packingChargeMinor > 0
      ? (Number(initial.packingChargeMinor) / 100).toFixed(2)
      : '',
  );
  const [packingMode, setPackingMode] = useState<'PER_ITEM' | 'FLAT'>(
    initial?.packingChargeMode ?? 'PER_ITEM',
  );
  const [gstBps, setGstBps] = useState(String(initial?.gstRateBps ?? 500));
  const [taxMode, setTaxMode] = useState<TaxModeValue>(toTaxModeValue(initial?.isTaxInclusive));
  const [hsnSacCode, setHsnSacCode] = useState(initial?.hsnSacCode ?? '');
  const [kitchenStation, setKitchenStation] = useState(initial?.kitchenStation ?? 'KITCHEN');
  const [scheduleId, setScheduleId] = useState<string>(initial?.scheduleId ?? 'ALWAYS');
  const [directInventoryItemId, setDirectInventoryItemId] = useState<string>(
    initial?.directInventoryItemId ?? 'NONE',
  );
  const [isAvailable, setIsAvailable] = useState(initial?.isAvailable ?? true);
  const [isDiscountable, setIsDiscountable] = useState(initial?.isDiscountable ?? true);
  const [isOpenPrice, setIsOpenPrice] = useState(initial?.isOpenPrice ?? false);

  const [hasVariations, setHasVariations] = useState(
    Boolean(initial?.hasVariations || (initial?.variations.length ?? 0) > 0),
  );
  const [variations, setVariations] = useState<VariationDraft[]>(() =>
    (initial?.variations ?? []).map((v) => ({
      key: v.id,
      id: v.id,
      templateId: v.templateId ?? null,
      department: v.department ?? '',
      name: v.name,
      shortCode: v.shortCode ?? '',
      barcode: v.barcode ?? '',
      mrpRs:
        v.mrpMinor !== null && v.mrpMinor !== undefined ? (Number(v.mrpMinor) / 100).toFixed(2) : '',
      priceRs: (Number(v.priceMinor) / 100).toFixed(2),
      packingRs:
        v.packingChargeMinor !== null && v.packingChargeMinor !== undefined
          ? (Number(v.packingChargeMinor) / 100).toFixed(2)
          : '',
      gstBps: v.gstRateBps !== null && v.gstRateBps !== undefined ? String(v.gstRateBps) : 'INHERIT',
      kitchenStation: v.kitchenStation ?? 'INHERIT',
      scheduleId: v.scheduleId ?? 'ALWAYS',
      isDefault: v.isDefault,
      isAvailable: v.isAvailable ?? true,
      addonLinks: v.addonLinks ?? [],
    })),
  );
  const [editingVarKey, setEditingVarKey] = useState<string | null>(null);
  const editingVar = variations.find((v) => v.key === editingVarKey) ?? null;

  const [dishAddonLinks, setDishAddonLinks] = useState<AddonLinkDraft[]>(initial?.addonLinks ?? []);
  const [editingLink, setEditingLink] = useState<{
    scope: 'dish' | string; // 'dish' or variation key
    addonGroupId: string;
    groupName: string;
    minStr: string;
    maxStr: string;
    repeatVal: 'INHERIT' | 'YES' | 'NO';
  } | null>(null);

  function toggleDishAddonGroup(groupId: string, checked: boolean) {
    setDishAddonLinks((prev) =>
      checked
        ? prev.some((l) => l.addonGroupId === groupId)
          ? prev
          : [...prev, { addonGroupId: groupId, minChoicesOverride: null, maxChoicesOverride: null, allowRepeatOverride: null }]
        : prev.filter((l) => l.addonGroupId !== groupId),
    );
  }

  function toggleVarAddonGroup(varKey: string, groupId: string, checked: boolean) {
    setVariations((prev) =>
      prev.map((v) => {
        if (v.key !== varKey) return v;
        const nextLinks = checked
          ? v.addonLinks.some((l) => l.addonGroupId === groupId)
            ? v.addonLinks
            : [...v.addonLinks, { addonGroupId: groupId, minChoicesOverride: null, maxChoicesOverride: null, allowRepeatOverride: null }]
          : v.addonLinks.filter((l) => l.addonGroupId !== groupId);
        return { ...v, addonLinks: nextLinks };
      }),
    );
  }

  function openLinkOverride(scope: 'dish' | string, link: AddonLinkDraft) {
    const grp = addonGroups.find((g) => g.id === link.addonGroupId);
    setEditingLink({
      scope,
      addonGroupId: link.addonGroupId,
      groupName: grp?.name ?? 'Add-on group',
      minStr: link.minChoicesOverride === null ? '' : String(link.minChoicesOverride),
      maxStr: link.maxChoicesOverride === null ? '' : String(link.maxChoicesOverride),
      repeatVal: link.allowRepeatOverride === null ? 'INHERIT' : link.allowRepeatOverride ? 'YES' : 'NO',
    });
  }

  function saveLinkOverride() {
    if (!editingLink) return;
    const min = editingLink.minStr.trim() === '' ? null : Math.max(0, Number(editingLink.minStr) || 0);
    const max = editingLink.maxStr.trim() === '' ? null : Math.max(1, Number(editingLink.maxStr) || 1);
    if (min !== null && max !== null && min > max) {
      toast.error('Min choices cannot exceed max choices.');
      return;
    }
    const repeat = editingLink.repeatVal === 'INHERIT' ? null : editingLink.repeatVal === 'YES';
    const patch = (l: AddonLinkDraft): AddonLinkDraft =>
      l.addonGroupId === editingLink.addonGroupId
        ? { ...l, minChoicesOverride: min, maxChoicesOverride: max, allowRepeatOverride: repeat }
        : l;

    if (editingLink.scope === 'dish') {
      setDishAddonLinks((prev) => prev.map(patch));
    } else {
      setVariations((prev) =>
        prev.map((v) => (v.key === editingLink.scope ? { ...v, addonLinks: v.addonLinks.map(patch) } : v)),
      );
    }
    setEditingLink(null);
  }

  function addVariationRow(preset?: { id: string; department: string; name: string }) {
    setVariations((prev) => {
      if (preset && prev.some((v) => v.templateId === preset.id)) {
        toast.info(`${preset.name} is already added.`);
        return prev;
      }
      return [
        ...prev,
        {
          key: `new-${Date.now()}-${prev.length}`,
          templateId: preset?.id ?? null,
          department: preset?.department ?? '',
          name: preset?.name ?? '',
          shortCode: '',
          barcode: '',
          mrpRs: '',
          priceRs: '',
          packingRs: '',
          gstBps: 'INHERIT',
          kitchenStation: 'INHERIT',
          scheduleId: 'ALWAYS',
          isDefault: prev.length === 0,
          isAvailable: true,
          addonLinks: [],
        },
      ];
    });
  }

  function updateVariation(key: string, patch: Partial<VariationDraft>) {
    setVariations((prev) =>
      prev.map((v) => {
        if (patch.isDefault) {
          return v.key === key ? { ...v, ...patch, isDefault: true } : { ...v, isDefault: false };
        }
        return v.key === key ? { ...v, ...patch } : v;
      }),
    );
  }

  function removeVariation(key: string) {
    setVariations((prev) => {
      const next = prev.filter((v) => v.key !== key);
      if (next.length > 0 && !next.some((v) => v.isDefault)) {
        next[0] = { ...next[0]!, isDefault: true };
      }
      return next;
    });
  }

  function handleToggleVariations(enabled: boolean) {
    setHasVariations(enabled);
    if (enabled && variations.length === 0) {
      addVariationRow();
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!categoryId) {
      toast.error('Create a category first.');
      return;
    }

    const cleanedVariations = hasVariations
      ? variations.map((v) => ({
          id: v.id,
          templateId: v.templateId,
          department: v.department.trim() || null,
          name: v.name.trim(),
          shortCode: v.shortCode.trim() || null,
          barcode: v.barcode.trim() || null,
          mrpMinor: v.mrpRs.trim() ? parsePaiseFromRupees(v.mrpRs) : null,
          priceMinor: parsePaiseFromRupees(v.priceRs),
          packingChargeMinor: v.packingRs.trim() ? parsePaiseFromRupees(v.packingRs) : null,
          gstRateBps: v.gstBps === 'INHERIT' ? null : Number(v.gstBps),
          kitchenStation: v.kitchenStation === 'INHERIT' ? null : v.kitchenStation,
          scheduleId: v.scheduleId === 'ALWAYS' ? null : v.scheduleId,
          isDefault: v.isDefault,
          isAvailable: v.isAvailable,
          addonLinks: v.addonLinks,
        }))
      : [];

    if (hasVariations && cleanedVariations.length === 0) {
      toast.error('Add at least one variation or turn off "Has variations".');
      return;
    }
    if (cleanedVariations.some((v) => !v.name)) {
      toast.error('Every variation needs a name.');
      return;
    }

    const defaultVar = cleanedVariations.find((v) => v.isDefault) ?? cleanedVariations[0];
    const basePriceMinor =
      hasVariations && defaultVar ? defaultVar.priceMinor : parsePaiseFromRupees(priceRs);

    const payload = {
      outletId,
      categoryId,
      name: name.trim(),
      shortCode: shortCode.trim() || null,
      kotPrintName: kotPrintName.trim() || null,
      barcode: barcode.trim() || null,
      description: description.trim(),
      dietaryType,
      prepTimeMinutes: prepTime.trim() ? Math.max(0, Math.min(240, Number(prepTime) || 0)) : null,
      allowDecimals,
      basePriceMinor,
      mrpMinor: mrpRs.trim() ? parsePaiseFromRupees(mrpRs) : null,
      packingChargeMinor: packingRs.trim() ? parsePaiseFromRupees(packingRs) : 0,
      packingChargeMode: packingMode,
      gstRateBps: Number(gstBps),
      isTaxInclusive: fromTaxModeValue(taxMode),
      hsnSacCode: hsnSacCode.trim() || null,
      kitchenStation,
      scheduleId: scheduleId === 'ALWAYS' ? null : scheduleId,
      directInventoryItemId: directInventoryItemId === 'NONE' ? null : directInventoryItemId,
      isAvailable,
      isDiscountable,
      isOpenPrice,
      hasVariations: hasVariations && cleanedVariations.length > 0,
      variations: cleanedVariations,
      addonLinks: dishAddonLinks,
    };

    startTransition(async () => {
      const res = initial
        ? await updateMenuItemAction({ ...payload, itemId: initial.id })
        : await createMenuItemAction(payload);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(res.message ?? (isEdit ? 'Dish updated.' : 'Dish created.'));
      router.push('/menu/dishes');
      router.refresh();
    });
  }

  function handleDelete() {
    if (!initial) return;
    startTransition(async () => {
      const res = await deleteMenuItemAction(outletId, initial.id);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(res.message ?? 'Dish removed.');
      router.push('/menu/dishes');
      router.refresh();
    });
  }

  return (
    <form onSubmit={handleSubmit} className="max-w-2xl space-y-6">
      <Button asChild type="button" variant="ghost" size="sm" className="-ml-2">
        <Link href="/menu/dishes">
          <HugeiconsIcon icon={ArrowLeft01Icon} />
          Back to Base Menu
        </Link>
      </Button>

      <div className="space-y-8">
        <section className="space-y-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold">Details</h2>
            <p className="text-sm text-muted-foreground">
              Basic information shown on POS and printed tickets.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="dish-name">Dish name</Label>
              <Input
                id="dish-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Paneer Butter Masala"
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="dish-code">Short code</Label>
              <Input
                id="dish-code"
                value={shortCode}
                onChange={(e) => setShortCode(e.target.value)}
                placeholder="PBM"
              />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="dish-kot-name">KOT print name (optional)</Label>
              <Input
                id="dish-kot-name"
                value={kotPrintName}
                onChange={(e) => setKotPrintName(e.target.value)}
                placeholder="Shorter name for kitchen tickets"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="dish-barcode">Barcode (optional)</Label>
              <Input
                id="dish-barcode"
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                placeholder="EAN / SKU barcode"
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="dish-description">Description</Label>
            <Textarea
              id="dish-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional short description"
              rows={3}
            />
          </div>
        </section>

        <Separator />

        <section className="space-y-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold">Pricing &amp; Variations</h2>
            <p className="text-sm text-muted-foreground">
              Set a base price or add size/portion variations. MRP is informational only.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="dish-price">Base price (₹)</Label>
              <Input
                id="dish-price"
                type="number"
                step="0.01"
                min="0"
                value={priceRs}
                onChange={(e) => setPriceRs(e.target.value)}
                placeholder={hasVariations ? 'From default variation' : '0.00'}
                disabled={hasVariations || isOpenPrice}
                required={!hasVariations && !isOpenPrice}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="dish-mrp">MRP (₹, optional)</Label>
              <Input
                id="dish-mrp"
                type="number"
                step="0.01"
                min="0"
                value={mrpRs}
                onChange={(e) => setMrpRs(e.target.value)}
                placeholder="Informational only"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 pt-1">
            <div className="space-y-0.5">
              <Label htmlFor="dish-open-price">Open price</Label>
              <p className="text-sm text-muted-foreground">
                Cashier enters price at order time (e.g. seasonal fish).
              </p>
            </div>
            <Switch
              id="dish-open-price"
              checked={isOpenPrice}
              onCheckedChange={setIsOpenPrice}
            />
          </div>

          <div className="flex items-center justify-between gap-4 pt-1">
            <div className="space-y-0.5">
              <Label htmlFor="dish-has-variations">Has variations</Label>
              <p className="text-sm text-muted-foreground">
                Base price automatically syncs to the default variation.
              </p>
            </div>
            <Switch
              id="dish-has-variations"
              checked={hasVariations}
              onCheckedChange={handleToggleVariations}
            />
          </div>

          {hasVariations && (
            <div className="space-y-3">
              {variationTemplates.length > 0 && (
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">Quick add from variation library</Label>
                  <div className="flex flex-wrap gap-1.5">
                    {variationTemplates.map((tpl) => (
                      <Button
                        key={tpl.id}
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => addVariationRow(tpl)}
                      >
                        <HugeiconsIcon icon={Add01Icon} className="size-3" />
                        {tpl.department}: {tpl.name}
                      </Button>
                    ))}
                  </div>
                </div>
              )}

              <div className="rounded-md border">
                <Table className="min-w-[480px] table-fixed">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead className="w-28 text-right">Price (₹)</TableHead>
                      <TableHead className="w-20 text-center">Default</TableHead>
                      <TableHead className="w-20 text-center">
                        <span className="sr-only">Actions</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {variations.map((v) => (
                      <TableRow key={v.key}>
                        <TableCell>
                          <div className="space-y-1">
                            <Input
                              value={v.name}
                              onChange={(e) => updateVariation(v.key, { name: e.target.value })}
                              placeholder="Half, Full, Large"
                              required
                            />
                            {v.department && (
                              <span className="text-[11px] text-muted-foreground">{v.department}</span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Input
                            type="number"
                            step="0.01"
                            min="0"
                            className="text-right tabular-nums"
                            value={v.priceRs}
                            onChange={(e) => updateVariation(v.key, { priceRs: e.target.value })}
                            placeholder="0.00"
                            required
                          />
                        </TableCell>
                        <TableCell className="text-center">
                          <div className="inline-flex justify-center">
                            <Checkbox
                              checked={v.isDefault}
                              onCheckedChange={() => updateVariation(v.key, { isDefault: true })}
                              aria-label={`Set ${v.name || 'variation'} as default`}
                            />
                          </div>
                        </TableCell>
                        <TableCell className="text-center">
                          <div className="flex items-center justify-center gap-0.5">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              onClick={() => setEditingVarKey(v.key)}
                              title="Variation overrides & add-ons"
                              aria-label={`Edit details for ${v.name || 'variation'}`}
                            >
                              <HugeiconsIcon
                                icon={SlidersHorizontalIcon}
                                className="text-muted-foreground"
                              />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              onClick={() => removeVariation(v.key)}
                              aria-label={`Remove ${v.name || 'variation'}`}
                            >
                              <HugeiconsIcon icon={Delete02Icon} className="text-muted-foreground" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={() => addVariationRow()}>
                <HugeiconsIcon icon={Add01Icon} />
                Add custom variation
              </Button>
            </div>
          )}

          <div className="grid gap-4 pt-1 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="dish-packing">Packing charge (₹)</Label>
              <Input
                id="dish-packing"
                type="number"
                step="0.01"
                min="0"
                value={packingRs}
                onChange={(e) => setPackingRs(e.target.value)}
                placeholder="0.00"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="dish-packing-mode">Packing charge mode</Label>
              <Select
                value={packingMode}
                onValueChange={(v) => setPackingMode(v as 'PER_ITEM' | 'FLAT')}
              >
                <SelectTrigger id="dish-packing-mode">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="PER_ITEM">Per quantity</SelectItem>
                  <SelectItem value="FLAT">Once per dish/variation per order</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </section>

        <Separator />

        <section className="space-y-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold">Add-on Groups</h2>
            <p className="text-sm text-muted-foreground">
              Dish-wide modifiers offered on all variations. Click the tune icon on any checked group to override min/max/repeat just for this dish.
            </p>
          </div>
          {addonGroups.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No add-on groups yet. Create them under{' '}
              <Link href="/menu/addons" className="underline underline-offset-4">
                Add-on Groups
              </Link>
              .
            </p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {addonGroups.map((group) => {
                const link = dishAddonLinks.find((l) => l.addonGroupId === group.id);
                const checked = Boolean(link);
                return (
                  <div
                    key={group.id}
                    className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm"
                  >
                    <label
                      htmlFor={`addon-link-${group.id}`}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5"
                    >
                      <Checkbox
                        id={`addon-link-${group.id}`}
                        checked={checked}
                        onCheckedChange={(c) => toggleDishAddonGroup(group.id, c === true)}
                      />
                      <span className="truncate font-medium" title={group.name}>
                        {group.name}
                      </span>
                    </label>
                    <div className="flex shrink-0 items-center gap-1">
                      {link && hasRuleOverride(link) ? (
                        <Badge variant="secondary" className="text-[10px]">
                          Custom
                        </Badge>
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          {formatGroupRuleShort(group)}
                        </span>
                      )}
                      {link && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="size-6"
                          title="Override rules for this dish"
                          onClick={() => openLinkOverride('dish', link)}
                        >
                          <HugeiconsIcon icon={SlidersHorizontalIcon} className="size-3.5 text-muted-foreground" />
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <Separator />

        <section className="space-y-4">
          <h2 className="text-sm font-semibold">Organization</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="dish-category">Category</Label>
              <Select value={categoryId} onValueChange={setCategoryId}>
                <SelectTrigger id="dish-category">
                  <SelectValue placeholder="Select category" />
                </SelectTrigger>
                <SelectContent>
                  {categories.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="dish-diet">Dietary type</Label>
              <Select
                value={dietaryType}
                onValueChange={(v) => setDietaryType(v as 'VEG' | 'NON_VEG' | 'EGG')}
              >
                <SelectTrigger id="dish-diet">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="VEG">
                    <span className="flex items-center gap-2">
                      <DietaryIcon type="VEG" />
                      Veg
                    </span>
                  </SelectItem>
                  <SelectItem value="NON_VEG">
                    <span className="flex items-center gap-2">
                      <DietaryIcon type="NON_VEG" />
                      Non-Veg
                    </span>
                  </SelectItem>
                  <SelectItem value="EGG">
                    <span className="flex items-center gap-2">
                      <DietaryIcon type="EGG" />
                      Egg
                    </span>
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="dish-station">Kitchen station</Label>
              <Select value={kitchenStation} onValueChange={setKitchenStation}>
                <SelectTrigger id="dish-station">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {stationOptions.map((s) => (
                    <SelectItem key={s.id} value={s.code}>
                      {s.name} ({s.code})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="dish-prep">Prep time (minutes, optional)</Label>
              <Input
                id="dish-prep"
                type="number"
                min={0}
                max={240}
                value={prepTime}
                onChange={(e) => setPrepTime(e.target.value)}
                placeholder="e.g. 15"
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="dish-direct-inv">Direct stock deduction (optional)</Label>
            <Select value={directInventoryItemId} onValueChange={setDirectInventoryItemId}>
              <SelectTrigger id="dish-direct-inv">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="NONE">Use recipe / BOM (or untracked)</SelectItem>
                {inventoryItems.map((inv) => (
                  <SelectItem key={inv.id} value={inv.id}>
                    {inv.name} ({inv.baseUnitCode})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              For packaged or bottled items (e.g. soft drinks), pick the stock item to deduct 1:1 on sale without creating a recipe.
            </p>
          </div>

          <p className="text-xs text-muted-foreground">
            Order channel &amp; dining section visibility is managed centrally under{' '}
            <Link href="/menu/channels" className="underline underline-offset-4">
              Multi-Menu &amp; Channels
            </Link>
            .
          </p>
        </section>

        <Separator />

        <section className="space-y-4">
          <h2 className="text-sm font-semibold">Tax</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="dish-gst">GST slab</Label>
              <Select value={gstBps} onValueChange={setGstBps}>
                <SelectTrigger id="dish-gst">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {GST_SLABS.map((slab) => (
                    <SelectItem key={slab.bps} value={String(slab.bps)}>
                      {slab.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="dish-tax-mode">Tax mode</Label>
              <Select value={taxMode} onValueChange={(v) => setTaxMode(v as TaxModeValue)}>
                <SelectTrigger id="dish-tax-mode">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="DEFAULT">Outlet default</SelectItem>
                  <SelectItem value="INCLUSIVE">Inclusive</SelectItem>
                  <SelectItem value="EXCLUSIVE">Exclusive</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="dish-hsn">HSN / SAC code</Label>
            <Input
              id="dish-hsn"
              value={hsnSacCode}
              onChange={(e) => setHsnSacCode(e.target.value)}
              placeholder="Optional"
            />
          </div>
        </section>

        <Separator />

        <section className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="space-y-0.5">
              <h2 className="text-sm font-semibold">Availability Schedule</h2>
              <p className="text-xs text-muted-foreground">
                Assign a reusable daypart schedule. Category schedules also apply automatically.
              </p>
            </div>
            <Link
              href="/menu/availability"
              className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
            >
              Manage schedules
            </Link>
          </div>
          <Select value={scheduleId} onValueChange={setScheduleId}>
            <SelectTrigger id="dish-schedule">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALWAYS">Always available (24×7)</SelectItem>
              {schedules.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name} ({formatWindowsSummary(s.windows)})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </section>

        <Separator />

        <section className="space-y-4">
          <h2 className="text-sm font-semibold">POS Settings</h2>
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="dish-available" className="font-normal">
              Available for ordering
            </Label>
            <Switch
              id="dish-available"
              checked={isAvailable}
              onCheckedChange={setIsAvailable}
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="dish-decimals" className="font-normal">
              Allow fractional quantities (e.g. 0.5)
            </Label>
            <Switch
              id="dish-decimals"
              checked={allowDecimals}
              onCheckedChange={setAllowDecimals}
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="dish-discountable" className="font-normal">
              Allow discounts
            </Label>
            <Switch
              id="dish-discountable"
              checked={isDiscountable}
              onCheckedChange={setIsDiscountable}
            />
          </div>
        </section>

        <Separator />

        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Button type="submit" disabled={isPending}>
              {isEdit ? 'Save changes' : 'Create dish'}
            </Button>
            <Button asChild type="button" variant="outline">
              <Link href="/menu/dishes">Cancel</Link>
            </Button>
          </div>
          {isEdit && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button type="button" variant="destructive" disabled={isPending}>
                  <HugeiconsIcon icon={Delete02Icon} />
                  Delete dish
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete dish?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This will remove{' '}
                    <span className="font-medium text-foreground">{initial?.name}</span> from the
                    menu and hide it from POS screens.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    disabled={isPending}
                    onClick={handleDelete}
                  >
                    Delete dish
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
      </div>

      {/* Per-Variation Advanced Overrides Dialog */}
      <Dialog
        open={editingVar !== null}
        onOpenChange={(open) => {
          if (!open) setEditingVarKey(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Variation settings{editingVar?.name ? `: ${editingVar.name}` : ''}
            </DialogTitle>
            <DialogDescription>
              Override dish-level codes, tax, kitchen station, schedule, packing charge, or attach variation-specific add-on groups.
            </DialogDescription>
          </DialogHeader>
          {editingVar && (
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="var-dept">Department (optional)</Label>
                  <Input
                    id="var-dept"
                    value={editingVar.department}
                    onChange={(e) => updateVariation(editingVar.key, { department: e.target.value })}
                    placeholder="Portion, Size"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="var-schedule">Schedule</Label>
                  <Select
                    value={editingVar.scheduleId}
                    onValueChange={(v) => updateVariation(editingVar.key, { scheduleId: v })}
                  >
                    <SelectTrigger id="var-schedule">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ALWAYS">Inherit from dish</SelectItem>
                      {schedules.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="var-short-code">Short code</Label>
                  <Input
                    id="var-short-code"
                    value={editingVar.shortCode}
                    onChange={(e) => updateVariation(editingVar.key, { shortCode: e.target.value })}
                    placeholder="Optional"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="var-barcode">Barcode</Label>
                  <Input
                    id="var-barcode"
                    value={editingVar.barcode}
                    onChange={(e) => updateVariation(editingVar.key, { barcode: e.target.value })}
                    placeholder="Optional"
                  />
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="var-mrp">MRP (₹, optional)</Label>
                  <Input
                    id="var-mrp"
                    type="number"
                    step="0.01"
                    min="0"
                    value={editingVar.mrpRs}
                    onChange={(e) => updateVariation(editingVar.key, { mrpRs: e.target.value })}
                    placeholder="Informational"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="var-packing">Packing charge (₹)</Label>
                  <Input
                    id="var-packing"
                    type="number"
                    step="0.01"
                    min="0"
                    value={editingVar.packingRs}
                    onChange={(e) => updateVariation(editingVar.key, { packingRs: e.target.value })}
                    placeholder="Inherit from dish"
                  />
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="var-gst">GST slab</Label>
                  <Select
                    value={editingVar.gstBps}
                    onValueChange={(v) => updateVariation(editingVar.key, { gstBps: v })}
                  >
                    <SelectTrigger id="var-gst">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="INHERIT">Inherit from dish</SelectItem>
                      {GST_SLABS.map((slab) => (
                        <SelectItem key={slab.bps} value={String(slab.bps)}>
                          {slab.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="var-station">Kitchen station</Label>
                  <Select
                    value={editingVar.kitchenStation}
                    onValueChange={(v) => updateVariation(editingVar.key, { kitchenStation: v })}
                  >
                    <SelectTrigger id="var-station">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="INHERIT">Inherit from dish</SelectItem>
                      {stationOptions.map((s) => (
                        <SelectItem key={s.id} value={s.code}>
                          {s.name} ({s.code})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {addonGroups.length > 0 && (
                <div className="space-y-2">
                  <Label>Variation-specific add-on groups (overrides dish-level rules)</Label>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {addonGroups.map((group) => {
                      const link = editingVar.addonLinks.find((l) => l.addonGroupId === group.id);
                      return (
                        <div
                          key={group.id}
                          className="flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-sm"
                        >
                          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                            <Checkbox
                              checked={Boolean(link)}
                              onCheckedChange={(c) =>
                                toggleVarAddonGroup(editingVar.key, group.id, c === true)
                              }
                            />
                            <span className="truncate">{group.name}</span>
                          </label>
                          {link && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              className="size-6"
                              onClick={() => openLinkOverride(editingVar.key, link)}
                            >
                              <HugeiconsIcon icon={SlidersHorizontalIcon} className="size-3.5 text-muted-foreground" />
                            </Button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="var-avail" className="font-normal">
                  Available
                </Label>
                <Switch
                  id="var-avail"
                  checked={editingVar.isAvailable}
                  onCheckedChange={(checked) =>
                    updateVariation(editingVar.key, { isAvailable: checked })
                  }
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button type="button" onClick={() => setEditingVarKey(null)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Per-Link Add-on Rule Override Dialog */}
      <Dialog
        open={editingLink !== null}
        onOpenChange={(open) => {
          if (!open) setEditingLink(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rule override: {editingLink?.groupName}</DialogTitle>
            <DialogDescription>
              Leave blank to inherit the add-on group&apos;s default rules.
            </DialogDescription>
          </DialogHeader>
          {editingLink && (
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="ovr-min">Min choices</Label>
                  <Input
                    id="ovr-min"
                    type="number"
                    min={0}
                    max={50}
                    value={editingLink.minStr}
                    onChange={(e) => setEditingLink({ ...editingLink, minStr: e.target.value })}
                    placeholder="Inherit"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ovr-max">Max choices</Label>
                  <Input
                    id="ovr-max"
                    type="number"
                    min={1}
                    max={50}
                    value={editingLink.maxStr}
                    onChange={(e) => setEditingLink({ ...editingLink, maxStr: e.target.value })}
                    placeholder="Inherit"
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="ovr-repeat">Allow repeat</Label>
                <Select
                  value={editingLink.repeatVal}
                  onValueChange={(v) =>
                    setEditingLink({ ...editingLink, repeatVal: v as 'INHERIT' | 'YES' | 'NO' })
                  }
                >
                  <SelectTrigger id="ovr-repeat">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="INHERIT">Inherit from group</SelectItem>
                    <SelectItem value="YES">Allow repeat</SelectItem>
                    <SelectItem value="NO">Disallow repeat</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditingLink(null)}>
              Cancel
            </Button>
            <Button type="button" onClick={saveLinkOverride}>
              Apply override
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </form>
  );
}
