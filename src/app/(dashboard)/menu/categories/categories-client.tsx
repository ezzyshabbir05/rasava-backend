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
  createCategoryAction,
  deleteCategoryAction,
  reorderCategoriesAction,
  updateCategoryAction,
} from '@/app/actions/menu-actions';
import Link from 'next/link';
import { formatWindowsSummary, type AvailabilityWindow } from '@/lib/menu-validation';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

interface ScheduleOption {
  id: string;
  name: string;
  windows: AvailabilityWindow[];
}

interface CategoryRow {
  id: string;
  name: string;
  displayOrder: number;
  scheduleId: string | null;
}

function DraggableCategoryRow({
  category,
  scheduleMap,
  dragDisabled,
  isPending,
  onEdit,
  onDelete,
}: {
  category: CategoryRow;
  scheduleMap: Map<string, ScheduleOption>;
  dragDisabled: boolean;
  isPending: boolean;
  onEdit: (cat: CategoryRow) => void;
  onDelete: (cat: CategoryRow) => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: category.id,
    disabled: dragDisabled,
  });

  const style: React.CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
  };

  const sched = category.scheduleId ? scheduleMap.get(category.scheduleId) : undefined;
  const scheduleSummary = sched
    ? `${sched.name} (${formatWindowsSummary(sched.windows)})`
    : 'Always available';

  return (
    <TableRow
      ref={setNodeRef}
      style={style}
      data-dragging={isDragging || undefined}
      className="relative data-[dragging=true]:z-10 data-[dragging=true]:bg-background data-[dragging=true]:opacity-90 data-[dragging=true]:shadow-sm"
    >
      <TableCell className="w-10 text-center">
        <Button
          ref={setActivatorNodeRef}
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={dragDisabled}
          aria-label={`Reorder ${category.name}`}
          title={dragDisabled ? 'Clear search to reorder categories' : 'Drag to reorder'}
          className="cursor-grab touch-none text-muted-foreground hover:bg-transparent hover:text-foreground active:cursor-grabbing disabled:cursor-not-allowed"
          {...attributes}
          {...listeners}
        >
          <HugeiconsIcon icon={DragDropVerticalIcon} className="size-4" />
        </Button>
      </TableCell>
      <TableCell className="truncate font-medium" title={category.name}>
        {category.name}
      </TableCell>
      <TableCell className="truncate text-sm text-muted-foreground" title={scheduleSummary}>
        {scheduleSummary}
      </TableCell>
      <TableCell className="text-center">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={isPending}
              aria-label={`Actions for ${category.name}`}
            >
              <HugeiconsIcon icon={MoreHorizontalIcon} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onEdit(category)}>
              <HugeiconsIcon icon={Edit02Icon} />
              Edit category
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => onDelete(category)}
            >
              <HugeiconsIcon icon={Delete02Icon} />
              Delete category
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  );
}

export function CategoriesClient({
  outletId,
  categories,
  schedules,
}: {
  outletId: string;
  categories: CategoryRow[];
  schedules: ScheduleOption[];
}) {
  const router = useRouter();
  const dndId = useId();
  const [isPending, startTransition] = useTransition();
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<CategoryRow[]>(categories);
  const scheduleMap = useMemo(() => new Map(schedules.map((s) => [s.id, s])), [schedules]);

  useEffect(() => {
    setItems(categories);
  }, [categories]);

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<CategoryRow | null>(null);
  const [pendingDelete, setPendingDelete] = useState<CategoryRow | null>(null);
  const [name, setName] = useState('');
  const [scheduleId, setScheduleId] = useState<string>('ALWAYS');

  const sensors = useSensors(
    useSensor(MouseSensor, {
      activationConstraint: { distance: 4 },
    }),
    useSensor(TouchSensor, {
      activationConstraint: { delay: 150, tolerance: 5 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const isFiltered = search.trim().length > 0;
  const dragDisabled = isFiltered || isPending || items.length < 2;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? items.filter((c) => c.name.toLowerCase().includes(q)) : items;
  }, [items, search]);

  const sortableIds = useMemo(() => filtered.map((c) => c.id), [filtered]);

  function openCreate() {
    setEditing(null);
    setName('');
    setScheduleId('ALWAYS');
    setOpen(true);
  }

  function openEdit(cat: CategoryRow) {
    setEditing(cat);
    setName(cat.name);
    setScheduleId(cat.scheduleId ?? 'ALWAYS');
    setOpen(true);
  }

  function handleDragEnd(event: DragEndEvent) {
    if (isFiltered) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const oldIndex = items.findIndex((c) => c.id === String(active.id));
    const newIndex = items.findIndex((c) => c.id === String(over.id));
    if (oldIndex === -1 || newIndex === -1) return;

    const previous = items;
    const reordered = arrayMove(items, oldIndex, newIndex);
    setItems(reordered);

    startTransition(async () => {
      const res = await reorderCategoriesAction({
        outletId,
        orderedIds: reordered.map((c) => c.id),
      });
      if (!res.ok) {
        setItems(previous);
        toast.error(res.error);
        return;
      }
      toast.success(res.message ?? 'Category order saved.');
      router.refresh();
    });
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const payload = {
      outletId,
      name: name.trim(),
      scheduleId: scheduleId === 'ALWAYS' ? null : scheduleId,
    };
    startTransition(async () => {
      const res = editing
        ? await updateCategoryAction({ ...payload, categoryId: editing.id })
        : await createCategoryAction(payload);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(res.message ?? (editing ? 'Category updated.' : 'Category added.'));
      setOpen(false);
      router.refresh();
    });
  }

  function handleDelete(cat: CategoryRow) {
    startTransition(async () => {
      const res = await deleteCategoryAction(outletId, cat.id);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(res.message ?? 'Category removed.');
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
            placeholder="Search categories..."
            className="pl-9"
          />
        </div>

        <Button onClick={openCreate}>
          <HugeiconsIcon icon={Add01Icon} />
          Add category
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
                <TableHead>Category</TableHead>
                <TableHead className="w-56">Schedule</TableHead>
                <TableHead className="w-12 text-center" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-10 text-center text-muted-foreground">
                    {items.length === 0 ? 'No categories yet.' : 'No categories match your search.'}
                  </TableCell>
                </TableRow>
              ) : (
                <SortableContext items={sortableIds} strategy={verticalListSortingStrategy}>
                  {filtered.map((c) => (
                    <DraggableCategoryRow
                      key={c.id}
                      category={c}
                      scheduleMap={scheduleMap}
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
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? 'Edit category' : 'Add category'}</DialogTitle>
            <DialogDescription>
              Categories group dishes on POS screens and control optional daypart hours.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="category-name">Category name</Label>
              <Input
                id="category-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Starters, Main Course"
                required
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="category-schedule">Availability schedule</Label>
                <Link
                  href="/menu/availability"
                  className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
                >
                  Manage schedules
                </Link>
              </div>
              <Select value={scheduleId} onValueChange={setScheduleId}>
                <SelectTrigger id="category-schedule">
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
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={isPending}>
                {editing ? 'Save changes' : 'Save category'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(next) => {
          if (!next) setPendingDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete category?</AlertDialogTitle>
            <AlertDialogDescription>
              This will remove{' '}
              <span className="font-medium text-foreground">{pendingDelete?.name}</span>. Categories
              that still contain active dishes cannot be deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={isPending}
              onClick={() => {
                if (!pendingDelete) return;
                const target = pendingDelete;
                setPendingDelete(null);
                handleDelete(target);
              }}
            >
              Delete category
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
