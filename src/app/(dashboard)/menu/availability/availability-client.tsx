'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  Add01Icon,
  Delete02Icon,
  Edit02Icon,
  Search01Icon,
} from '@hugeicons/core-free-icons';
import {
  bulkToggleCategoryAvailabilityAction,
  createMenuScheduleAction,
  deleteMenuScheduleAction,
  restoreAllPausedItemsAction,
  toggleItemAvailabilityAction,
  updateMenuScheduleAction,
} from '@/app/actions/menu-actions';
import {
  toggleAddonOptionAvailabilityAction,
  toggleVariationAvailabilityAction,
} from '@/app/actions/menu-management-actions';
import { formatISTDateTime } from '@/lib/format';
import {
  AUTO_RESTORE_PRESETS,
  formatWindowsSummary,
  isWindowsActiveAt,
  resolveAutoTurnOnAt,
  type AvailabilitySchedule,
  type AvailabilityWindow,
} from '@/lib/menu-validation';
import { ScheduleEditor } from '@/components/menu/schedule-editor';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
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

type TargetKind = 'item' | 'variation' | 'addon' | 'category';

interface ScheduleRow {
  id: string;
  name: string;
  windows: AvailabilityWindow[];
}

interface CategoryRow {
  id: string;
  name: string;
  scheduleId: string | null;
}

interface AvailabilityRow {
  id: string;
  name: string;
  groupName: string;
  categoryId?: string;
  categoryScheduleId?: string | null;
  scheduleId?: string | null;
  isAvailable: boolean;
  autoTurnOnAt: string | null;
}

export function AvailabilityBoardClient({
  outletId,
  schedules,
  categories,
  items,
  variations,
  addons,
}: {
  outletId: string;
  schedules: ScheduleRow[];
  categories: CategoryRow[];
  items: AvailabilityRow[];
  variations: AvailabilityRow[];
  addons: AvailabilityRow[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'AVAILABLE' | 'UNAVAILABLE'>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');

  const [pendingUnavailable, setPendingUnavailable] = useState<{
    kind: TargetKind;
    id: string;
    name: string;
  } | null>(null);
  const [restorePreset, setRestorePreset] = useState('MANUAL');
  const [customDateTime, setCustomDateTime] = useState('');

  // Schedule CRUD modal
  const [schedOpen, setSchedOpen] = useState(false);
  const [editingSched, setEditingSched] = useState<ScheduleRow | null>(null);
  const [schedName, setSchedName] = useState('');
  const [schedValue, setSchedValue] = useState<AvailabilitySchedule | null>({
    windows: [{ days: [1, 2, 3, 4, 5, 6, 7], start: '09:00', end: '22:00' }],
  });

  const scheduleMap = useMemo(() => new Map(schedules.map((s) => [s.id, s])), [schedules]);
  const pausedTotal = useMemo(
    () =>
      items.filter((i) => !i.isAvailable).length +
      variations.filter((v) => !v.isAvailable).length +
      addons.filter((a) => !a.isAvailable).length,
    [items, variations, addons],
  );

  function getScheduleStatus(row: AvailabilityRow): {
    label: string;
    variant: 'success' | 'destructive' | 'secondary' | 'outline';
    scheduleLabel: string;
  } {
    const catSched = row.categoryScheduleId ? scheduleMap.get(row.categoryScheduleId) : undefined;
    const ownSched = row.scheduleId ? scheduleMap.get(row.scheduleId) : undefined;
    const scheduleLabel = ownSched
      ? ownSched.name
      : catSched
        ? `${catSched.name} (cat)`
        : '24×7';

    if (!row.isAvailable) {
      return {
        label: row.autoTurnOnAt ? 'Paused' : 'Off (Manual)',
        variant: 'destructive',
        scheduleLabel,
      };
    }
    if (catSched && !isWindowsActiveAt(catSched.windows)) {
      return { label: 'Category Off-Hours', variant: 'secondary', scheduleLabel };
    }
    if (ownSched && !isWindowsActiveAt(ownSched.windows)) {
      return { label: 'Off-Hours', variant: 'secondary', scheduleLabel };
    }
    return { label: 'Available', variant: 'success', scheduleLabel };
  }

  const filterRows = (rows: AvailabilityRow[], checkCat = false) => {
    const q = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (checkCat && categoryFilter !== 'ALL' && row.categoryId !== categoryFilter) return false;
      if (statusFilter === 'AVAILABLE' && !row.isAvailable) return false;
      if (statusFilter === 'UNAVAILABLE' && row.isAvailable) return false;
      if (q && !row.name.toLowerCase().includes(q) && !row.groupName.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  };

  const filteredItems = useMemo(
    () => filterRows(items, true),
    [items, search, statusFilter, categoryFilter],
  );
  const filteredVariations = useMemo(
    () => filterRows(variations),
    [variations, search, statusFilter],
  );
  const filteredAddons = useMemo(
    () => filterRows(addons),
    [addons, search, statusFilter],
  );

  function commitToggle(
    kind: TargetKind,
    id: string,
    next: boolean,
    autoTurnOnAt: string | null = null,
  ) {
    startTransition(async () => {
      const res =
        kind === 'category'
          ? await bulkToggleCategoryAvailabilityAction(outletId, id, next, autoTurnOnAt)
          : kind === 'item'
            ? await toggleItemAvailabilityAction(outletId, id, next, autoTurnOnAt)
            : kind === 'variation'
              ? await toggleVariationAvailabilityAction(outletId, id, next, autoTurnOnAt)
              : await toggleAddonOptionAvailabilityAction(outletId, id, next, autoTurnOnAt);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(res.message ?? (next ? 'Marked available on POS.' : 'Marked unavailable on POS.'));
      router.refresh();
    });
  }

  function handleRestoreAll() {
    startTransition(async () => {
      const res = await restoreAllPausedItemsAction(outletId);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(res.message ?? 'Restored all paused items.');
      router.refresh();
    });
  }

  function openCreateSchedule() {
    setEditingSched(null);
    setSchedName('');
    setSchedValue({
      windows: [{ days: [1, 2, 3, 4, 5, 6, 7], start: '09:00', end: '22:00' }],
    });
    setSchedOpen(true);
  }

  function openEditSchedule(s: ScheduleRow) {
    setEditingSched(s);
    setSchedName(s.name);
    setSchedValue({ windows: s.windows });
    setSchedOpen(true);
  }

  function handleSaveSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (!schedName.trim() || !schedValue || schedValue.windows.length === 0) {
      toast.error('Enter a schedule name and at least one time window.');
      return;
    }
    startTransition(async () => {
      const res = editingSched
        ? await updateMenuScheduleAction({
            outletId,
            scheduleId: editingSched.id,
            name: schedName.trim(),
            windows: schedValue.windows,
          })
        : await createMenuScheduleAction({
            outletId,
            name: schedName.trim(),
            windows: schedValue.windows,
          });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setSchedOpen(false);
      toast.success(res.message ?? 'Schedule saved.');
      router.refresh();
    });
  }

  function handleDeleteSchedule(scheduleId: string) {
    startTransition(async () => {
      const res = await deleteMenuScheduleAction(outletId, scheduleId);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(res.message ?? 'Schedule removed.');
      router.refresh();
    });
  }

  function renderTable(
    kind: Exclude<TargetKind, 'category'>,
    rows: AvailabilityRow[],
    nameHeader: string,
    groupHeader: string,
    emptyText: string,
  ) {
    return (
      <div className="rounded-lg border">
        <Table className="min-w-[700px] table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead>{nameHeader}</TableHead>
              <TableHead className="w-36">{groupHeader}</TableHead>
              <TableHead className="w-32">Schedule</TableHead>
              <TableHead className="w-36 text-center">Status</TableHead>
              <TableHead className="w-40">Auto Turn-On</TableHead>
              <TableHead className="w-20 text-center">On</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                  {emptyText}
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => {
                const st = getScheduleStatus(row);
                return (
                  <TableRow key={row.id}>
                    <TableCell className="truncate font-medium" title={row.name}>
                      {row.name}
                    </TableCell>
                    <TableCell className="truncate text-muted-foreground" title={row.groupName}>
                      {row.groupName}
                    </TableCell>
                    <TableCell className="truncate text-xs text-muted-foreground" title={st.scheduleLabel}>
                      {st.scheduleLabel}
                    </TableCell>
                    <TableCell className="text-center">
                      <Badge variant={st.variant}>{st.label}</Badge>
                    </TableCell>
                    <TableCell className="truncate text-xs text-muted-foreground">
                      {!row.isAvailable && row.autoTurnOnAt
                        ? formatISTDateTime(row.autoTurnOnAt)
                        : '—'}
                    </TableCell>
                    <TableCell className="text-center">
                      <Switch
                        checked={row.isAvailable}
                        disabled={isPending}
                        aria-label={`Toggle ${row.name} availability`}
                        onCheckedChange={(v) => {
                          if (v) {
                            commitToggle(kind, row.id, true, null);
                          } else {
                            setRestorePreset('MANUAL');
                            setCustomDateTime('');
                            setPendingUnavailable({ kind, id: row.id, name: row.name });
                          }
                        }}
                      />
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Tabs defaultValue="dishes">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <TabsList>
            <TabsTrigger value="dishes">Dishes ({items.length})</TabsTrigger>
            <TabsTrigger value="variations">Variations ({variations.length})</TabsTrigger>
            <TabsTrigger value="addons">Add-ons ({addons.length})</TabsTrigger>
            <TabsTrigger value="schedules">Schedules ({schedules.length})</TabsTrigger>
          </TabsList>

          <div className="flex flex-wrap items-center gap-2">
            {pausedTotal > 0 && (
              <Button variant="outline" size="sm" disabled={isPending} onClick={handleRestoreAll}>
                Turn all ON ({pausedTotal})
              </Button>
            )}
            <div className="relative w-full sm:w-52">
              <HugeiconsIcon
                icon={Search01Icon}
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search..."
                className="pl-9"
              />
            </div>
            <Select
              value={statusFilter}
              onValueChange={(v) => setStatusFilter(v as 'ALL' | 'AVAILABLE' | 'UNAVAILABLE')}
            >
              <SelectTrigger className="w-36" aria-label="Filter by status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All statuses</SelectItem>
                <SelectItem value="AVAILABLE">On (Available)</SelectItem>
                <SelectItem value="UNAVAILABLE">Paused / Off</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <TabsContent value="dishes" className="space-y-3">
          {categories.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2">
              <div className="flex items-center gap-2">
                <Label htmlFor="avail-cat-filter" className="text-xs text-muted-foreground">
                  Category
                </Label>
                <Select value={categoryFilter} onValueChange={setCategoryFilter}>
                  <SelectTrigger id="avail-cat-filter" className="h-8 w-48">
                    <SelectValue />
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
              </div>
              {categoryFilter !== 'ALL' && (
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isPending}
                    onClick={() => commitToggle('category', categoryFilter, true, null)}
                  >
                    Turn category ON
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={isPending}
                    onClick={() => {
                      const cat = categories.find((c) => c.id === categoryFilter);
                      setRestorePreset('MANUAL');
                      setCustomDateTime('');
                      setPendingUnavailable({
                        kind: 'category',
                        id: categoryFilter,
                        name: `${cat?.name ?? 'Category'} (all dishes)`,
                      });
                    }}
                  >
                    Pause category
                  </Button>
                </div>
              )}
            </div>
          )}
          {renderTable('item', filteredItems, 'Dish', 'Category', 'No dishes match your filter.')}
        </TabsContent>

        <TabsContent value="variations">
          {renderTable(
            'variation',
            filteredVariations,
            'Variation',
            'Dish',
            variations.length === 0 ? 'No variations configured yet.' : 'No variations match your filter.',
          )}
        </TabsContent>

        <TabsContent value="addons">
          {renderTable(
            'addon',
            filteredAddons,
            'Option',
            'Add-on Group',
            addons.length === 0 ? 'No add-on options configured yet.' : 'No add-on options match your filter.',
          )}
        </TabsContent>

        <TabsContent value="schedules" className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              Define reusable dayparts once (e.g. Breakfast, Dinner, Weekend Brunch) and assign them to categories, dishes, or variations.
            </p>
            <Button onClick={openCreateSchedule}>
              <HugeiconsIcon icon={Add01Icon} />
              New schedule
            </Button>
          </div>
          {schedules.length === 0 ? (
            <div className="rounded-lg border border-dashed py-12 text-center text-sm text-muted-foreground">
              No timing schedules yet. All menu items are currently available 24×7.
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {schedules.map((s) => {
                const activeNow = isWindowsActiveAt(s.windows);
                return (
                  <Card key={s.id}>
                    <CardHeader>
                      <CardTitle>{s.name}</CardTitle>
                      <CardDescription>{formatWindowsSummary(s.windows)}</CardDescription>
                      <CardAction className="flex items-center gap-0.5">
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          disabled={isPending}
                          onClick={() => openEditSchedule(s)}
                          aria-label={`Edit ${s.name}`}
                        >
                          <HugeiconsIcon icon={Edit02Icon} className="text-muted-foreground" />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          disabled={isPending}
                          onClick={() => handleDeleteSchedule(s.id)}
                          aria-label={`Remove ${s.name}`}
                        >
                          <HugeiconsIcon icon={Delete02Icon} className="text-muted-foreground" />
                        </Button>
                      </CardAction>
                    </CardHeader>
                    <CardContent>
                      <Badge variant={activeNow ? 'success' : 'secondary'}>
                        {activeNow ? 'Active now' : 'Outside hours'}
                      </Badge>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* Mark Unavailable Dialog */}
      <Dialog
        open={pendingUnavailable !== null}
        onOpenChange={(open) => {
          if (!open) setPendingUnavailable(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mark unavailable</DialogTitle>
            <DialogDescription>
              Choose when{' '}
              <span className="font-medium text-foreground">{pendingUnavailable?.name}</span>{' '}
              should automatically become available again on POS.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="auto-turn-on-preset">Auto turn-on</Label>
              <Select value={restorePreset} onValueChange={setRestorePreset}>
                <SelectTrigger id="auto-turn-on-preset">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {AUTO_RESTORE_PRESETS.map((p) => (
                    <SelectItem key={p.value} value={p.value}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {restorePreset === 'CUSTOM' && (
              <div className="space-y-2">
                <Label htmlFor="auto-turn-on-custom">Restore date &amp; time (IST)</Label>
                <Input
                  id="auto-turn-on-custom"
                  type="datetime-local"
                  value={customDateTime}
                  onChange={(e) => setCustomDateTime(e.target.value)}
                />
              </div>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPendingUnavailable(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={isPending || (restorePreset === 'CUSTOM' && !customDateTime)}
              onClick={() => {
                if (!pendingUnavailable) return;
                const { kind, id } = pendingUnavailable;
                let customIso: string | null = null;
                if (restorePreset === 'CUSTOM' && customDateTime) {
                  const raw = customDateTime.length === 16 ? `${customDateTime}:00+05:30` : `${customDateTime}+05:30`;
                  const parsed = new Date(raw);
                  if (Number.isNaN(parsed.getTime())) {
                    toast.error('Choose a valid future date and time.');
                    return;
                  }
                  customIso = parsed.toISOString();
                }
                const autoAt = resolveAutoTurnOnAt(restorePreset, new Date(), { customIso });
                if (restorePreset === 'CUSTOM' && !autoAt) {
                  toast.error('Choose a future date and time.');
                  return;
                }
                setPendingUnavailable(null);
                commitToggle(kind, id, false, autoAt);
              }}
            >
              Mark unavailable
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Schedule Create / Edit Dialog */}
      <Dialog open={schedOpen} onOpenChange={setSchedOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingSched ? 'Edit schedule' : 'Create schedule'}</DialogTitle>
            <DialogDescription>
              Updates apply immediately to every category, dish, and variation linked to this schedule.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveSchedule} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="sched-name">Schedule name</Label>
              <Input
                id="sched-name"
                value={schedName}
                onChange={(e) => setSchedName(e.target.value)}
                placeholder="Breakfast, Lunch, Weekend Brunch"
                required
              />
            </div>
            <ScheduleEditor
              value={schedValue}
              onChange={setSchedValue}
              label="Time windows (IST)"
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setSchedOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={isPending || !schedName.trim() || !schedValue?.windows.length}
              >
                {editingSched ? 'Save schedule' : 'Create schedule'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
