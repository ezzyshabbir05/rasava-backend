'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  CornerDownRightIcon,
  PercentIcon,
  Search01Icon,
  Undo02Icon,
} from '@hugeicons/core-free-icons';
import {
  bulkApplyChannelMarkupAction,
  clearAllScopeOverridesAction,
  clearChannelOverrideAction,
  upsertChannelOverrideAction,
} from '@/app/actions/menu-management-actions';
import { formatINR, parsePaiseFromRupees } from '@/lib/format';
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
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

const DEFAULT_CHANNELS = [
  { code: 'DINE_IN', label: 'Dine-In' },
  { code: 'TAKEAWAY', label: 'Takeaway' },
  { code: 'DELIVERY', label: 'Delivery' },
];

type OrderChannel = string;

const ROUNDING_OPTIONS = [
  { value: '0', label: 'No rounding' },
  { value: '1', label: 'Nearest ₹1' },
  { value: '5', label: 'Nearest ₹5' },
  { value: '10', label: 'Nearest ₹10' },
] as const;

type Mode = 'channel' | 'section';

interface CategoryOption {
  id: string;
  name: string;
}

interface ItemRow {
  id: string;
  name: string;
  categoryId: string;
  categoryName: string;
  dietaryType: string;
  basePriceMinor: number;
}

interface VariationRow {
  id: string;
  menuItemId: string;
  name: string;
  priceMinor: number;
}

interface OverrideRow {
  id: string;
  menuItemId: string;
  menuItemVariationId: string | null;
  channelCode: string | null;
  sectionId: string | null;
  priceMinor: number | null;
  isVisible: boolean;
}

interface TargetRow {
  key: string;
  menuItemId: string;
  menuItemVariationId: string | null;
  itemName: string;
  variationName: string | null;
  displayLabel: string;
  categoryId: string;
  categoryName: string;
  dietaryType: string;
  basePriceMinor: number;
  isVariation: boolean;
}

function targetKey(menuItemId: string, menuItemVariationId: string | null) {
  return menuItemVariationId ? `${menuItemId}:${menuItemVariationId}` : menuItemId;
}

function previewMarkupPrice(baseMinor: number, markupPct: number, roundingStepRupees: number) {
  const raw = baseMinor * (1 + markupPct / 100);
  if (!roundingStepRupees || roundingStepRupees <= 0) return Math.max(0, Math.round(raw));
  const stepMinor = roundingStepRupees * 100;
  return Math.max(0, Math.round(raw / stepMinor) * stepMinor);
}

export function ChannelsClient({
  outletId,
  categories,
  items,
  variations,
  sections,
  channels = DEFAULT_CHANNELS,
  overrides,
}: {
  outletId: string;
  categories: CategoryOption[];
  items: ItemRow[];
  variations: VariationRow[];
  sections: Array<{ id: string; name: string }>;
  channels?: Array<{ code: string; label: string }>;
  overrides: OverrideRow[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [mode, setMode] = useState<Mode>('channel');
  const [selectedChannel, setSelectedChannel] = useState<OrderChannel>(channels[0]?.code ?? 'DINE_IN');
  const [selectedSectionId, setSelectedSectionId] = useState<string>(sections[0]?.id ?? '');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');

  const [markupOpen, setMarkupOpen] = useState(false);
  const [markupPct, setMarkupPct] = useState('15');
  const [roundingStep, setRoundingStep] = useState('5');
  const [draftPrices, setDraftPrices] = useState<Record<string, string>>({});
  const [pendingReset, setPendingReset] = useState<{ target: TargetRow; overrideId: string } | null>(
    null,
  );
  const [resetAllOpen, setResetAllOpen] = useState(false);

  const isSectionMode = mode === 'section' && sections.length > 0;
  const activeChannelLabel =
    channels.find((c) => c.code === selectedChannel)?.label ?? selectedChannel;
  const activeSectionLabel =
    sections.find((s) => s.id === selectedSectionId)?.name ?? 'Selected area';
  const activeScopeLabel = isSectionMode ? activeSectionLabel : activeChannelLabel;

  const scopeOverrideCount = useMemo(() => {
    let n = 0;
    for (const o of overrides) {
      const matches = isSectionMode
        ? o.sectionId === selectedSectionId && !o.channelCode
        : o.channelCode === selectedChannel && !o.sectionId;
      if (matches) n++;
    }
    return n;
  }, [overrides, isSectionMode, selectedChannel, selectedSectionId]);

  const allTargets = useMemo<TargetRow[]>(() => {
    const varsByItem = new Map<string, VariationRow[]>();
    for (const v of variations) {
      const list = varsByItem.get(v.menuItemId) ?? [];
      list.push(v);
      varsByItem.set(v.menuItemId, list);
    }

    const rows: TargetRow[] = [];
    for (const item of items) {
      rows.push({
        key: targetKey(item.id, null),
        menuItemId: item.id,
        menuItemVariationId: null,
        itemName: item.name,
        variationName: null,
        displayLabel: item.name,
        categoryId: item.categoryId,
        categoryName: item.categoryName,
        dietaryType: item.dietaryType,
        basePriceMinor: item.basePriceMinor,
        isVariation: false,
      });

      const itemVars = varsByItem.get(item.id) ?? [];
      for (const v of itemVars) {
        rows.push({
          key: targetKey(item.id, v.id),
          menuItemId: item.id,
          menuItemVariationId: v.id,
          itemName: item.name,
          variationName: v.name,
          displayLabel: `${item.name} / ${v.name}`,
          categoryId: item.categoryId,
          categoryName: item.categoryName,
          dietaryType: item.dietaryType,
          basePriceMinor: v.priceMinor,
          isVariation: true,
        });
      }
    }
    return rows;
  }, [items, variations]);

  const overrideMap = useMemo(() => {
    const map = new Map<string, OverrideRow>();
    for (const o of overrides) {
      const matches = isSectionMode
        ? o.sectionId === selectedSectionId && !o.channelCode
        : o.channelCode === selectedChannel && !o.sectionId;
      if (matches) {
        map.set(targetKey(o.menuItemId, o.menuItemVariationId ?? null), o);
      }
    }
    return map;
  }, [overrides, isSectionMode, selectedChannel, selectedSectionId]);

  const filteredTargets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allTargets.filter((target) => {
      if (categoryFilter !== 'ALL' && target.categoryId !== categoryFilter) return false;
      if (
        q &&
        !target.displayLabel.toLowerCase().includes(q) &&
        !target.categoryName.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [allTargets, categoryFilter, search]);

  const hasActiveFilters = search.trim().length > 0 || categoryFilter !== 'ALL';

  const parsedMarkup = Number(markupPct);
  const sampleItem = items[0];
  const markupPreviewValid =
    sampleItem && Number.isFinite(parsedMarkup) && parsedMarkup >= -90 && parsedMarkup <= 300;

  function clearFilters() {
    setSearch('');
    setCategoryFilter('ALL');
  }

  function clearDraft(key: string) {
    setDraftPrices((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function handleSavePrice(target: TargetRow) {
    const raw = draftPrices[target.key];
    if (raw === undefined) return;
    const trimmed = raw.trim();
    const priceMinor = trimmed === '' ? null : parsePaiseFromRupees(trimmed);
    if (priceMinor !== null && priceMinor < 0) {
      toast.error('Price cannot be negative.');
      return;
    }

    startTransition(async () => {
      const res = await upsertChannelOverrideAction({
        outletId,
        menuItemId: target.menuItemId,
        menuItemVariationId: target.menuItemVariationId,
        channelCode: isSectionMode ? null : selectedChannel,
        sectionId: isSectionMode ? selectedSectionId : null,
        priceMinor,
      });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      clearDraft(target.key);
      toast.success(
        priceMinor === null
          ? `Reset to base price for ${activeScopeLabel}.`
          : `Override price saved for ${activeScopeLabel}.`,
      );
      router.refresh();
    });
  }

  function handleToggleVisible(target: TargetRow, nextVisible: boolean) {
    startTransition(async () => {
      const res = await upsertChannelOverrideAction({
        outletId,
        menuItemId: target.menuItemId,
        menuItemVariationId: target.menuItemVariationId,
        channelCode: isSectionMode ? null : selectedChannel,
        sectionId: isSectionMode ? selectedSectionId : null,
        isVisible: nextVisible,
      });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(
        nextVisible
          ? `Marked available ${isSectionMode ? 'in' : 'on'} ${activeScopeLabel}.`
          : `Marked unavailable ${isSectionMode ? 'in' : 'on'} ${activeScopeLabel}.`,
      );
      router.refresh();
    });
  }

  function handleReset(target: TargetRow, overrideId: string) {
    startTransition(async () => {
      const res = await clearChannelOverrideAction(outletId, overrideId);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      clearDraft(target.key);
      toast.success(res.message ?? 'Reset to base menu.');
      router.refresh();
    });
  }

  function handleBulkMarkup(e: React.FormEvent) {
    e.preventDefault();
    const pct = Number(markupPct);
    if (!Number.isFinite(pct) || pct < -90 || pct > 300) {
      toast.error('Markup percent must be between -90 and 300.');
      return;
    }
    startTransition(async () => {
      const res = await bulkApplyChannelMarkupAction(
        outletId,
        selectedChannel,
        pct,
        Number(roundingStep),
      );
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setMarkupOpen(false);
      setDraftPrices({});
      toast.success(res.message ?? `Markup applied to ${activeChannelLabel}.`);
      router.refresh();
    });
  }

  function handleResetAll() {
    startTransition(async () => {
      const res = await clearAllScopeOverridesAction(
        outletId,
        isSectionMode ? null : selectedChannel,
        isSectionMode ? selectedSectionId : null,
      );
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setDraftPrices({});
      setResetAllOpen(false);
      toast.success(res.message ?? `Cleared overrides for ${activeScopeLabel}.`);
      router.refresh();
    });
  }

  function renderResetAllButton() {
    if (scopeOverrideCount === 0) return null;
    return (
      <Button
        type="button"
        variant="outline"
        disabled={isPending}
        onClick={() => setResetAllOpen(true)}
      >
        <HugeiconsIcon icon={Undo02Icon} />
        Reset all
      </Button>
    );
  }

  function renderBulkMarkupDialog() {
    return (
      <Dialog open={markupOpen} onOpenChange={setMarkupOpen}>
        <DialogTrigger asChild>
          <Button variant="outline">
            <HugeiconsIcon icon={PercentIcon} />
            Bulk markup
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Apply bulk markup to {activeChannelLabel}</DialogTitle>
            <DialogDescription>
              Updates prices for all {allTargets.length} dishes and variations while preserving availability settings.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleBulkMarkup} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="markup-pct">Markup (%)</Label>
                <Input
                  id="markup-pct"
                  type="number"
                  step="0.1"
                  min={-90}
                  max={300}
                  value={markupPct}
                  onChange={(e) => setMarkupPct(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="markup-round">Rounding</Label>
                <Select value={roundingStep} onValueChange={setRoundingStep}>
                  <SelectTrigger id="markup-round">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ROUNDING_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {markupPreviewValid && (
              <p className="text-sm text-muted-foreground">
                Example: {sampleItem.name}{' '}
                <span className="tabular-nums">{formatINR(sampleItem.basePriceMinor)}</span>
                {' → '}
                <span className="font-medium tabular-nums text-foreground">
                  {formatINR(
                    previewMarkupPrice(
                      sampleItem.basePriceMinor,
                      parsedMarkup,
                      Number(roundingStep),
                    ),
                  )}
                </span>
              </p>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setMarkupOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={isPending}>
                Apply to {activeChannelLabel}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    );
  }

  function renderPanelContent() {
    return (
      <div className="space-y-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-center">
            {isSectionMode ? (
              <Select
                value={selectedSectionId}
                onValueChange={(v) => {
                  setSelectedSectionId(v);
                  setDraftPrices({});
                }}
              >
                <SelectTrigger className="w-full sm:w-44" aria-label="Select dining area">
                  <SelectValue placeholder="Select area" />
                </SelectTrigger>
                <SelectContent>
                  {sections.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Select
                value={selectedChannel}
                onValueChange={(v) => {
                  setSelectedChannel(v as OrderChannel);
                  setDraftPrices({});
                }}
              >
                <SelectTrigger className="w-full sm:w-40" aria-label="Select order type">
                  <SelectValue placeholder="Order type" />
                </SelectTrigger>
                <SelectContent>
                  {channels.map((c) => (
                    <SelectItem key={c.code} value={c.code}>
                      {c.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            <div className="relative w-full sm:max-w-xs">
              <HugeiconsIcon
                icon={Search01Icon}
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search dishes..."
                className="pl-9"
              />
            </div>

            <Select value={categoryFilter} onValueChange={setCategoryFilter}>
              <SelectTrigger className="w-full sm:w-44" aria-label="Filter by category">
                <SelectValue placeholder="All categories" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All categories</SelectItem>
                {categories.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {hasActiveFilters && (
              <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
                Clear
              </Button>
            )}
          </div>

          {sections.length === 0 && (
            <div className="flex items-center gap-2">
              {renderResetAllButton()}
              {renderBulkMarkupDialog()}
            </div>
          )}
        </div>

        <div className="rounded-lg border">
          <Table className="min-w-[720px] table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead className="w-10 text-center" />
                <TableHead>Dish</TableHead>
                <TableHead className="w-36">Category</TableHead>
                <TableHead className="w-24 text-right">Base</TableHead>
                <TableHead className="w-32 text-center">
                  {isSectionMode ? 'Area Price (₹)' : 'Override (₹)'}
                </TableHead>
                <TableHead className="w-24 text-center">Available</TableHead>
                <TableHead className="w-24 text-center">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredTargets.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="py-10 text-center text-muted-foreground">
                    {allTargets.length === 0
                      ? 'No dishes configured yet.'
                      : 'No dishes match your filter.'}
                  </TableCell>
                </TableRow>
              ) : (
                filteredTargets.map((target) => {
                  const ov = overrideMap.get(target.key);
                  const isVisible = ov?.isVisible ?? true;
                  const savedPrice =
                    ov?.priceMinor !== null && ov?.priceMinor !== undefined
                      ? (ov.priceMinor / 100).toFixed(2)
                      : '';
                  const draft = draftPrices[target.key] ?? savedPrice;
                  const isDirty = draft !== savedPrice;

                  return (
                    <TableRow key={target.key}>
                      <TableCell className="text-center">
                        {target.isVariation ? (
                          <HugeiconsIcon
                            icon={CornerDownRightIcon}
                            className="mx-auto size-3.5 text-muted-foreground"
                          />
                        ) : (
                          <DietaryIcon type={target.dietaryType} className="mx-auto" />
                        )}
                      </TableCell>
                      <TableCell>
                        {target.isVariation ? (
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className={
                                isVisible
                                  ? 'truncate'
                                  : 'truncate text-muted-foreground'
                              }
                              title={target.displayLabel}
                            >
                              <span className="text-muted-foreground">{target.itemName} / </span>
                              {target.variationName}
                            </span>
                          </div>
                        ) : (
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className={
                                isVisible
                                  ? 'truncate font-medium'
                                  : 'truncate font-medium text-muted-foreground'
                              }
                              title={target.itemName}
                            >
                              {target.itemName}
                            </span>
                          </div>
                        )}
                      </TableCell>
                      <TableCell
                        className="truncate text-muted-foreground"
                        title={target.categoryName}
                      >
                        {target.categoryName}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-muted-foreground">
                        {formatINR(target.basePriceMinor)}
                      </TableCell>
                      <TableCell className="text-right">
                        <Input
                          type="number"
                          step="0.01"
                          min={0}
                          placeholder="Base"
                          aria-label={`${activeScopeLabel} price for ${target.displayLabel}`}
                          className="text-right tabular-nums"
                          value={draft}
                          onChange={(e) =>
                            setDraftPrices((prev) => ({
                              ...prev,
                              [target.key]: e.target.value,
                            }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && isDirty) {
                              e.preventDefault();
                              handleSavePrice(target);
                            } else if (e.key === 'Escape' && isDirty) {
                              clearDraft(target.key);
                            }
                          }}
                        />
                      </TableCell>
                      <TableCell className="text-center">
                        <Switch
                          checked={isVisible}
                          disabled={isPending}
                          aria-label={`Toggle ${target.displayLabel} availability ${isSectionMode ? 'in' : 'on'} ${activeScopeLabel}`}
                          onCheckedChange={(v) => handleToggleVisible(target, v)}
                        />
                      </TableCell>
                      <TableCell className="text-center">
                        <div className="flex items-center justify-center gap-1">
                          {isDirty && (
                            <Button
                              size="sm"
                              disabled={isPending}
                              onClick={() => handleSavePrice(target)}
                            >
                              Save
                            </Button>
                          )}
                          {ov && (
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              disabled={isPending}
                              onClick={() => setPendingReset({ target, overrideId: ov.id })}
                              title="Reset to base menu"
                              aria-label={`Reset ${target.displayLabel} to base menu`}
                            >
                              <HugeiconsIcon icon={Undo02Icon} />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>

        <AlertDialog
          open={pendingReset !== null}
          onOpenChange={(next) => {
            if (!next) setPendingReset(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Reset to base menu?</AlertDialogTitle>
              <AlertDialogDescription>
                This will clear the custom price and availability settings for{' '}
                <span className="font-medium text-foreground">
                  {pendingReset?.target.displayLabel}
                </span>{' '}
                {isSectionMode ? 'in' : 'on'}{' '}
                <span className="font-medium text-foreground">{activeScopeLabel}</span>.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={isPending}
                onClick={() => {
                  if (!pendingReset) return;
                  const { target, overrideId } = pendingReset;
                  setPendingReset(null);
                  handleReset(target, overrideId);
                }}
              >
                Reset
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <AlertDialog open={resetAllOpen} onOpenChange={setResetAllOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Reset all overrides for {activeScopeLabel}?</AlertDialogTitle>
              <AlertDialogDescription>
                This will clear all {scopeOverrideCount} custom price and availability overrides{' '}
                {isSectionMode ? 'in' : 'on'}{' '}
                <span className="font-medium text-foreground">{activeScopeLabel}</span>.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction variant="destructive" disabled={isPending} onClick={handleResetAll}>
                Reset all
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    );
  }

  if (sections.length === 0) {
    return renderPanelContent();
  }

  return (
    <Tabs
      value={mode}
      onValueChange={(v) => {
        setMode(v as Mode);
        setDraftPrices({});
      }}
      className="gap-4"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <TabsList>
          <TabsTrigger value="channel">Order Types</TabsTrigger>
          <TabsTrigger value="section">Dining Areas</TabsTrigger>
        </TabsList>

        <div className="flex items-center gap-2">
          {renderResetAllButton()}
          {!isSectionMode && renderBulkMarkupDialog()}
        </div>
      </div>

      <TabsContent value="channel">{renderPanelContent()}</TabsContent>
      <TabsContent value="section">{renderPanelContent()}</TabsContent>
    </Tabs>
  );
}
