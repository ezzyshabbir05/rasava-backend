'use client';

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
import { restrictToVerticalAxis } from '@dnd-kit/modifiers';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  Add01Icon,
  Delete02Icon,
  DragDropVerticalIcon,
  Edit02Icon,
  MoreHorizontalIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons';
import {
  createSectionAction,
  deleteSectionAction,
  reorderSectionsAction,
  updateSectionAction,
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
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';

export interface SectionRow {
  id: string;
  name: string;
  displayOrder: number;
  isActive: boolean;
  tableCount: number;
  seatCount: number;
}

function DraggableSectionRow({
  section,
  dragDisabled,
  isPending,
  onEdit,
  onDelete,
}: {
  section: SectionRow;
  dragDisabled: boolean;
  isPending: boolean;
  onEdit: (sec: SectionRow) => void;
  onDelete: (sec: SectionRow) => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: section.id, disabled: dragDisabled });

  return (
    <TableRow
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(isDragging && 'bg-muted/60')}
    >
      <TableCell className="text-center">
        <button
          ref={setActivatorNodeRef}
          type="button"
          disabled={dragDisabled || isPending}
          aria-label={`Reorder ${section.name}`}
          className={cn(
            'inline-flex size-7 items-center justify-center rounded text-muted-foreground/70 hover:bg-muted hover:text-foreground',
            dragDisabled ? 'cursor-not-allowed opacity-30' : 'cursor-grab active:cursor-grabbing',
          )}
          {...attributes}
          {...listeners}
        >
          <HugeiconsIcon icon={DragDropVerticalIcon} className="size-4" />
        </button>
      </TableCell>
      <TableCell>
        <div className="flex items-center gap-2">
          <span
            className={cn(
              'font-medium',
              !section.isActive && 'text-muted-foreground line-through',
            )}
          >
            {section.name}
          </span>
          {!section.isActive && (
            <span className="text-xs text-muted-foreground">Hidden</span>
          )}
        </div>
      </TableCell>
      <TableCell className="text-muted-foreground tabular-nums">{section.tableCount}</TableCell>
      <TableCell className="text-muted-foreground tabular-nums">{section.seatCount}</TableCell>
      <TableCell className="text-center">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={isPending}
              aria-label={`Actions for ${section.name}`}
            >
              <HugeiconsIcon icon={MoreHorizontalIcon} className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-36">
            <DropdownMenuItem onSelect={() => onEdit(section)}>
              <HugeiconsIcon icon={Edit02Icon} className="size-4" />
              Edit
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-destructive focus:bg-destructive/10 focus:text-destructive"
              onSelect={() => onDelete(section)}
            >
              <HugeiconsIcon icon={Delete02Icon} className="size-4" />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  );
}

export function SectionsClient({
  outletId,
  sections,
}: {
  outletId: string;
  sections: SectionRow[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const dndId = useId();

  const [items, setItems] = useState(sections);
  useEffect(() => setItems(sections), [sections]);

  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<SectionRow | null>(null);
  const [name, setName] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [pendingDelete, setPendingDelete] = useState<SectionRow | null>(null);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const isFiltered = search.trim().length > 0;
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter((s) => s.name.toLowerCase().includes(q));
  }, [items, search]);

  const sortableIds = useMemo(() => filtered.map((s) => s.id), [filtered]);
  const dragDisabled = isFiltered || items.length < 2;

  function openCreate() {
    setEditing(null);
    setName('');
    setIsActive(true);
    setOpen(true);
  }

  function openEdit(sec: SectionRow) {
    setEditing(sec);
    setName(sec.name);
    setIsActive(sec.isActive);
    setOpen(true);
  }

  function handleDragEnd(event: DragEndEvent) {
    if (isFiltered) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const oldIndex = items.findIndex((s) => s.id === String(active.id));
    const newIndex = items.findIndex((s) => s.id === String(over.id));
    if (oldIndex === -1 || newIndex === -1) return;

    const previous = items;
    const reordered = arrayMove(items, oldIndex, newIndex);
    setItems(reordered);

    startTransition(async () => {
      const res = await reorderSectionsAction(
        outletId,
        reordered.map((s) => s.id),
      );
      if (!res.ok) {
        setItems(previous);
        toast.error(res.error);
        return;
      }
      toast.success(res.message ?? 'Section order saved.');
      router.refresh();
    });
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    startTransition(async () => {
      const res = editing
        ? await updateSectionAction({
            outletId,
            sectionId: editing.id,
            name: trimmed,
            isActive,
          })
        : await createSectionAction({ outletId, name: trimmed });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(res.message ?? (editing ? 'Section updated.' : 'Section added.'));
      setOpen(false);
      router.refresh();
    });
  }

  function handleDelete() {
    if (!pendingDelete) return;
    const id = pendingDelete.id;
    startTransition(async () => {
      const res = await deleteSectionAction(outletId, id);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setPendingDelete(null);
      toast.success(res.message ?? 'Section removed.');
      router.refresh();
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-xs">
          <HugeiconsIcon
            icon={Search01Icon}
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search sections..."
            className="pl-9"
          />
        </div>

        <Button onClick={openCreate}>
          <HugeiconsIcon icon={Add01Icon} />
          Add section
        </Button>
      </div>

      <div className="rounded-lg border">
        <DndContext
          id={dndId}
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={[restrictToVerticalAxis]}
          onDragEnd={handleDragEnd}
        >
          <Table className="min-w-[460px] table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead className="w-10 text-center">
                  <span className="sr-only">Reorder</span>
                </TableHead>
                <TableHead>Section</TableHead>
                <TableHead className="w-24">Tables</TableHead>
                <TableHead className="w-24">Seats</TableHead>
                <TableHead className="w-12 text-center" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                    {items.length === 0 ? 'No sections yet.' : 'No sections match your search.'}
                  </TableCell>
                </TableRow>
              ) : (
                <SortableContext items={sortableIds} strategy={verticalListSortingStrategy}>
                  {filtered.map((s) => (
                    <DraggableSectionRow
                      key={s.id}
                      section={s}
                      dragDisabled={dragDisabled}
                      isPending={isPending}
                      onEdit={openEdit}
                      onDelete={setPendingDelete}
                    />
                  ))}
                </SortableContext>
              )}
            </TableBody>
          </Table>
        </DndContext>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{editing ? 'Edit section' : 'Add section'}</DialogTitle>
            <DialogDescription>e.g. Main Hall, Rooftop, AC Lounge.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="section-name">Name</Label>
              <Input
                id="section-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Main Hall"
                maxLength={64}
                autoFocus
                required
              />
            </div>
            {editing && (
              <div className="flex items-center justify-between pt-1">
                <Label htmlFor="section-active" className="font-normal">
                  Visible on POS
                </Label>
                <Switch
                  id="section-active"
                  checked={isActive}
                  onCheckedChange={setIsActive}
                />
              </div>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={isPending || !name.trim()}>
                {editing ? 'Save' : 'Create'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) setPendingDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {pendingDelete?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete && pendingDelete.tableCount > 0
                ? `${pendingDelete.tableCount} ${pendingDelete.tableCount === 1 ? 'table' : 'tables'} will move to Unassigned. `
                : ''}
              Section-specific price overrides will also be removed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={isPending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={handleDelete}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
