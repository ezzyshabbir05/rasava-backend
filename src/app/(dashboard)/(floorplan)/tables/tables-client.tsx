'use client';

import Link from 'next/link';
import { useEffect, useId, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  Add01Icon,
  Delete02Icon,
  MoreHorizontalIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons';
import {
  bulkCreateTablesAction,
  createTableAction,
  deleteTableAction,
  reorderTablesAction,
  updateTableAction,
} from '@/app/actions/floorplan-actions';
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
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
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
import { cn } from '@/lib/utils';

export interface FloorSectionOption {
  id: string;
  name: string;
  displayOrder: number;
  isActive: boolean;
}

export interface DiningTableView {
  id: string;
  sectionId: string | null;
  tableCode: string;
  seatCapacity: number | null;
  displayOrder: number;
  isActive: boolean;
}

const SEAT_PRESETS = [2, 4, 6, 8];

function MinimalTableTile({
  table,
  dragEnabled,
  onEdit,
}: {
  table: DiningTableView;
  dragEnabled: boolean;
  onEdit: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: table.id,
    disabled: !dragEnabled,
  });

  const seats = table.seatCapacity ?? 0;

  return (
    <button
      ref={setNodeRef}
      type="button"
      style={{ transform: CSS.Transform.toString(transform), transition }}
      onClick={onEdit}
      {...(dragEnabled ? attributes : {})}
      {...(dragEnabled ? listeners : {})}
      className={cn(
        'flex h-22 flex-col items-center justify-center gap-1 rounded-xl border px-3 text-center transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
        table.isActive
          ? 'border-border/80 bg-card hover:border-foreground/30 hover:bg-muted/30'
          : 'border-border/50 bg-muted/20 text-muted-foreground opacity-60 hover:opacity-90',
        dragEnabled && 'cursor-grab active:cursor-grabbing',
        isDragging && 'z-20 shadow-md ring-2 ring-ring/40',
      )}
    >
      <span className="font-mono text-base font-semibold tracking-tight">{table.tableCode}</span>
      <span className="text-xs text-muted-foreground tabular-nums">
        {table.isActive ? `${seats} seats` : `${seats} · Hidden`}
      </span>
    </button>
  );
}

export function TablesClient({
  outletId,
  sections,
  tables,
}: {
  outletId: string;
  sections: FloorSectionOption[];
  tables: DiningTableView[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const dndId = useId();

  const [localTables, setLocalTables] = useState(tables);
  useEffect(() => setLocalTables(tables), [tables]);

  const [selectedSection, setSelectedSection] = useState<string>('ALL');
  const [search, setSearch] = useState('');

  // Table dialog
  const [tableDialogOpen, setTableDialogOpen] = useState(false);
  const [editingTable, setEditingTable] = useState<DiningTableView | null>(null);
  const [tblCode, setTblCode] = useState('');
  const [tblSectionId, setTblSectionId] = useState<string>('none');
  const [tblSeats, setTblSeats] = useState(4);
  const [tblActive, setTblActive] = useState(true);

  // Bulk generate dialog
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkSectionId, setBulkSectionId] = useState<string>('none');
  const [bulkPrefix, setBulkPrefix] = useState('T');
  const [bulkStart, setBulkStart] = useState(1);
  const [bulkCount, setBulkCount] = useState(6);
  const [bulkSeats, setBulkSeats] = useState(4);

  const [deleteTableTarget, setDeleteTableTarget] = useState<DiningTableView | null>(null);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const sectionIds = useMemo(() => new Set(sections.map((s) => s.id)), [sections]);
  const existingCodes = useMemo(
    () => new Set(localTables.map((t) => t.tableCode.toUpperCase())),
    [localTables],
  );

  const unassignedTables = useMemo(
    () => localTables.filter((t) => !t.sectionId),
    [localTables],
  );

  const filteredTables = useMemo(() => {
    const q = search.trim().toUpperCase();
    return localTables.filter((t) => {
      if (selectedSection !== 'ALL' && (t.sectionId ?? 'none') !== selectedSection) return false;
      if (q && !t.tableCode.toUpperCase().includes(q)) return false;
      return true;
    });
  }, [localTables, selectedSection, search]);

  const visibleGroups = useMemo(() => {
    const ordered: FloorSectionOption[] =
      selectedSection === 'ALL'
        ? sections
        : selectedSection === 'none'
          ? []
          : sections.filter((s) => s.id === selectedSection);

    const groups = ordered.map((section) => ({
      section,
      tables: filteredTables.filter((t) => t.sectionId === section.id),
    }));

    if (
      selectedSection === 'none' ||
      (selectedSection === 'ALL' && filteredTables.some((t) => !t.sectionId))
    ) {
      groups.push({
        section: { id: 'none', name: 'Unassigned', displayOrder: 9999, isActive: true },
        tables: filteredTables.filter((t) => !t.sectionId),
      });
    }
    return groups;
  }, [sections, filteredTables, selectedSection]);

  const canReorder = selectedSection !== 'ALL' && search.trim() === '';

  const totalSeats = useMemo(
    () => localTables.filter((t) => t.isActive).reduce((sum, t) => sum + (t.seatCapacity ?? 0), 0),
    [localTables],
  );

  const bulkSummary = useMemo(() => {
    const prefix = bulkPrefix.trim().toUpperCase();
    const start = Math.max(1, Math.min(999, Number(bulkStart) || 1));
    const count = Math.max(1, Math.min(50, Number(bulkCount) || 1));
    const codes: string[] = [];
    let skipped = 0;
    for (let i = 0; i < count; i += 1) {
      const code = `${prefix}${start + i}`;
      if (existingCodes.has(code)) skipped += 1;
      else if (code.length <= 16) codes.push(code);
    }
    return { codes, skipped };
  }, [bulkPrefix, bulkStart, bulkCount, existingCodes]);

  function defaultSectionId(): string {
    if (selectedSection !== 'ALL' && selectedSection !== 'none' && sectionIds.has(selectedSection)) {
      return selectedSection;
    }
    return sections[0]?.id ?? 'none';
  }

  function openCreateTable() {
    setEditingTable(null);
    setTblCode('');
    setTblSectionId(defaultSectionId());
    setTblSeats(4);
    setTblActive(true);
    setTableDialogOpen(true);
  }

  function openEditTable(table: DiningTableView) {
    setEditingTable(table);
    setTblCode(table.tableCode);
    setTblSectionId(table.sectionId ?? 'none');
    setTblSeats(table.seatCapacity ?? 4);
    setTblActive(table.isActive);
    setTableDialogOpen(true);
  }

  function openBulkCreate() {
    setBulkSectionId(defaultSectionId());
    setBulkPrefix('T');
    setBulkStart(localTables.length + 1);
    setBulkCount(6);
    setBulkSeats(4);
    setBulkOpen(true);
  }

  function handleSaveTable(e: React.FormEvent) {
    e.preventDefault();
    const code = tblCode.trim().toUpperCase();
    if (!code) return;
    const sectionId = tblSectionId === 'none' ? null : tblSectionId;
    startTransition(async () => {
      const res = editingTable
        ? await updateTableAction({
            outletId,
            tableId: editingTable.id,
            sectionId,
            tableCode: code,
            seatCapacity: tblSeats,
            isActive: tblActive,
          })
        : await createTableAction({
            outletId,
            sectionId,
            tableCode: code,
            seatCapacity: tblSeats,
          });
      if (!res.ok) return void toast.error(res.error);
      setTableDialogOpen(false);
      toast.success(res.message ?? 'Table saved.');
      router.refresh();
    });
  }

  function handleBulkCreate(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const res = await bulkCreateTablesAction({
        outletId,
        sectionId: bulkSectionId === 'none' ? null : bulkSectionId,
        prefix: bulkPrefix.trim(),
        startNumber: Math.max(1, Number(bulkStart) || 1),
        count: Math.max(1, Math.min(50, Number(bulkCount) || 1)),
        seatCapacity: Math.max(1, Math.min(500, Number(bulkSeats) || 4)),
        padZero: false,
      });
      if (!res.ok) return void toast.error(res.error);
      setBulkOpen(false);
      toast.success(res.message ?? 'Tables added.');
      router.refresh();
    });
  }

  function handleDeleteTable() {
    if (!deleteTableTarget) return;
    const id = deleteTableTarget.id;
    startTransition(async () => {
      const res = await deleteTableAction(outletId, id);
      if (!res.ok) return void toast.error(res.error);
      setDeleteTableTarget(null);
      setTableDialogOpen(false);
      toast.success(res.message ?? 'Table deleted.');
      router.refresh();
    });
  }

  function handleTableDragEnd(sectionId: string, event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const key = sectionId === 'none' ? null : sectionId;
    const group = localTables.filter((t) => t.sectionId === key);
    const oldIdx = group.findIndex((t) => t.id === active.id);
    const newIdx = group.findIndex((t) => t.id === over.id);
    if (oldIdx < 0 || newIdx < 0) return;

    const moved = arrayMove(group, oldIdx, newIdx);
    const nextAll: DiningTableView[] = [];
    let inserted = false;
    for (const t of localTables) {
      if (t.sectionId === key) {
        if (!inserted) {
          nextAll.push(...moved);
          inserted = true;
        }
      } else {
        nextAll.push(t);
      }
    }

    const prev = localTables;
    setLocalTables(nextAll);
    startTransition(async () => {
      const res = await reorderTablesAction(
        outletId,
        nextAll.map((t) => t.id),
      );
      if (!res.ok) {
        setLocalTables(prev);
        toast.error(res.error);
        return;
      }
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto pb-0.5">
          <button
            type="button"
            onClick={() => setSelectedSection('ALL')}
            className={cn(
              'shrink-0 rounded-full px-3 py-1.5 text-sm font-medium transition-colors',
              selectedSection === 'ALL'
                ? 'bg-foreground text-background'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            All
          </button>
          {sections.map((sec) => (
            <button
              key={sec.id}
              type="button"
              onClick={() => setSelectedSection(sec.id)}
              className={cn(
                'shrink-0 rounded-full px-3 py-1.5 text-sm font-medium transition-colors',
                selectedSection === sec.id
                  ? 'bg-foreground text-background'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                !sec.isActive && 'opacity-50',
              )}
            >
              {sec.name}
            </button>
          ))}
          {unassignedTables.length > 0 && (
            <button
              type="button"
              onClick={() => setSelectedSection('none')}
              className={cn(
                'shrink-0 rounded-full px-3 py-1.5 text-sm font-medium transition-colors',
                selectedSection === 'none'
                  ? 'bg-foreground text-background'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              Unassigned
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div className="relative w-40 sm:w-44">
            <HugeiconsIcon
              icon={Search01Icon}
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search"
              className="h-8 pl-8 text-xs"
            />
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="icon-sm" aria-label="More options">
                <HugeiconsIcon icon={MoreHorizontalIcon} className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem onSelect={openBulkCreate}>
                <HugeiconsIcon icon={Add01Icon} className="size-4" />
                Bulk add tables
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link href="/sections">Manage sections</Link>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Button type="button" size="sm" onClick={openCreateTable}>
            <HugeiconsIcon icon={Add01Icon} />
            Add table
          </Button>
        </div>
      </div>

      {localTables.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed py-20 text-center">
          <p className="text-sm font-medium">No tables yet</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Add individual tables or generate a numbered batch.
          </p>
          <div className="mt-5 flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={openBulkCreate}>
              Bulk add tables
            </Button>
            <Button type="button" size="sm" onClick={openCreateTable}>
              Add table
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-8">
          {visibleGroups.map(({ section, tables: grpTables }) => {
            const tiles = (
              <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7">
                {grpTables.map((t) => (
                  <MinimalTableTile
                    key={t.id}
                    table={t}
                    dragEnabled={canReorder}
                    onEdit={() => openEditTable(t)}
                  />
                ))}
              </div>
            );

            return (
              <section key={section.id} className="space-y-3">
                <div className="flex items-baseline gap-2">
                  <h2
                    className={cn(
                      'text-sm font-medium',
                      !section.isActive && 'text-muted-foreground line-through',
                    )}
                  >
                    {section.name}
                  </h2>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {grpTables.length}
                    {!section.isActive ? ' · Hidden' : ''}
                  </span>
                </div>

                {grpTables.length === 0 ? (
                  <div className="rounded-xl border border-dashed py-8 text-center text-xs text-muted-foreground">
                    {search.trim() ? 'No matching tables.' : 'No tables in this section.'}
                  </div>
                ) : canReorder ? (
                  <DndContext
                    id={`${dndId}-${section.id}`}
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    onDragEnd={(e) => handleTableDragEnd(section.id, e)}
                  >
                    <SortableContext
                      items={grpTables.map((t) => t.id)}
                      strategy={rectSortingStrategy}
                    >
                      {tiles}
                    </SortableContext>
                  </DndContext>
                ) : (
                  tiles
                )}
              </section>
            );
          })}

          <p className="text-xs text-muted-foreground tabular-nums">
            {localTables.length} {localTables.length === 1 ? 'table' : 'tables'} · {totalSeats}{' '}
            active seats
            {canReorder ? ' · Drag to reorder' : ''}
          </p>
        </div>
      )}

      {/* Table Dialog */}
      <Dialog open={tableDialogOpen} onOpenChange={setTableDialogOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{editingTable ? `Table ${editingTable.tableCode}` : 'New table'}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveTable} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="fp-tbl-code">Code</Label>
                <Input
                  id="fp-tbl-code"
                  value={tblCode}
                  onChange={(e) => setTblCode(e.target.value.toUpperCase())}
                  placeholder="T1"
                  maxLength={16}
                  className="font-mono uppercase"
                  autoFocus
                  required
                />
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="fp-tbl-section">Section</Label>
                  <Link
                    href="/sections"
                    className="text-[11px] text-muted-foreground underline underline-offset-4 hover:text-foreground"
                  >
                    Manage
                  </Link>
                </div>
                <Select value={tblSectionId} onValueChange={setTblSectionId}>
                  <SelectTrigger id="fp-tbl-section">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Unassigned</SelectItem>
                    {sections.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="fp-tbl-seats">Seats</Label>
              <div className="flex items-center gap-2">
                <Input
                  id="fp-tbl-seats"
                  type="number"
                  min={1}
                  max={500}
                  value={tblSeats}
                  onChange={(e) =>
                    setTblSeats(Math.max(1, Math.min(500, Number(e.target.value) || 1)))
                  }
                  className="w-20 font-mono tabular-nums"
                />
                <div className="flex gap-1">
                  {SEAT_PRESETS.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setTblSeats(p)}
                      className={cn(
                        'h-8 w-9 rounded-md border text-xs font-medium tabular-nums transition-colors',
                        tblSeats === p
                          ? 'border-foreground bg-foreground text-background'
                          : 'border-border text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {editingTable && (
              <div className="flex items-center justify-between pt-1">
                <Label htmlFor="fp-tbl-active" className="font-normal">
                  Visible on POS
                </Label>
                <Switch
                  id="fp-tbl-active"
                  checked={tblActive}
                  onCheckedChange={setTblActive}
                />
              </div>
            )}

            <DialogFooter className="flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
              {editingTable ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="text-destructive hover:bg-destructive/10 hover:text-destructive sm:mr-auto"
                  onClick={() => setDeleteTableTarget(editingTable)}
                >
                  <HugeiconsIcon icon={Delete02Icon} className="size-4" />
                  Delete
                </Button>
              ) : (
                <span />
              )}
              <div className="flex items-center justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setTableDialogOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={isPending || !tblCode.trim()}>
                  {editingTable ? 'Save' : 'Add'}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Bulk Generate Dialog */}
      <Dialog open={bulkOpen} onOpenChange={setBulkOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Bulk add tables</DialogTitle>
            <DialogDescription>Existing codes are skipped automatically.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleBulkCreate} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="fp-bulk-section">Section</Label>
                <Select value={bulkSectionId} onValueChange={setBulkSectionId}>
                  <SelectTrigger id="fp-bulk-section">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Unassigned</SelectItem>
                    {sections.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="fp-bulk-prefix">Prefix</Label>
                <Input
                  id="fp-bulk-prefix"
                  value={bulkPrefix}
                  onChange={(e) => setBulkPrefix(e.target.value.toUpperCase())}
                  placeholder="T"
                  maxLength={12}
                  className="font-mono uppercase"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-2">
                <Label htmlFor="fp-bulk-start">Start</Label>
                <Input
                  id="fp-bulk-start"
                  type="number"
                  min={1}
                  max={999}
                  value={bulkStart}
                  onChange={(e) => setBulkStart(Math.max(1, Number(e.target.value) || 1))}
                  className="font-mono tabular-nums"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="fp-bulk-count">Count</Label>
                <Input
                  id="fp-bulk-count"
                  type="number"
                  min={1}
                  max={50}
                  value={bulkCount}
                  onChange={(e) =>
                    setBulkCount(Math.max(1, Math.min(50, Number(e.target.value) || 1)))
                  }
                  className="font-mono tabular-nums"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="fp-bulk-seats">Seats</Label>
                <Input
                  id="fp-bulk-seats"
                  type="number"
                  min={1}
                  max={500}
                  value={bulkSeats}
                  onChange={(e) =>
                    setBulkSeats(Math.max(1, Math.min(500, Number(e.target.value) || 4)))
                  }
                  className="font-mono tabular-nums"
                />
              </div>
            </div>

            <p className="text-xs text-muted-foreground">
              {bulkSummary.codes.length > 0 ? (
                <>
                  Will create{' '}
                  <span className="font-mono text-foreground">
                    {bulkSummary.codes[0]}
                    {bulkSummary.codes.length > 1
                      ? `–${bulkSummary.codes[bulkSummary.codes.length - 1]}`
                      : ''}
                  </span>{' '}
                  ({bulkSummary.codes.length})
                  {bulkSummary.skipped > 0 ? `, skipping ${bulkSummary.skipped} existing` : ''}.
                </>
              ) : (
                'All generated codes already exist.'
              )}
            </p>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setBulkOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={isPending || bulkSummary.codes.length === 0}>
                Create
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Table Confirmation */}
      <AlertDialog
        open={deleteTableTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTableTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete table {deleteTableTarget?.tableCode}?</AlertDialogTitle>
            <AlertDialogDescription>
              If past orders reference this table, hide it instead of deleting.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={handleDeleteTable}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
