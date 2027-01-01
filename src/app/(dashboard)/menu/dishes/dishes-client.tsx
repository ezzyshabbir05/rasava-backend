'use client';

import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  Add01Icon,
  Delete02Icon,
  Download01Icon,
  Edit02Icon,
  File01Icon,
  MoreHorizontalIcon,
  Search01Icon,
} from '@hugeicons/core-free-icons';
import { deleteMenuItemAction } from '@/app/actions/menu-actions';
import { formatINR } from '@/lib/format';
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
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

interface DishRow {
  id: string;
  categoryId: string;
  categoryName: string;
  name: string;
  shortCode: string | null;
  dietaryType: string;
  basePriceMinor: number;
  gstRateBps: number;
  isTaxInclusive: boolean | null;
  kitchenStation: string;
  kitchenStationName: string;
  isAvailable: boolean;
}

function formatTaxSummary(gstRateBps: number, isTaxInclusive: boolean | null): string {
  const rate = `${gstRateBps / 100}%`;
  if (isTaxInclusive === true) return `${rate} Incl.`;
  if (isTaxInclusive === false) return `${rate} Excl.`;
  return rate;
}

import { csvEscape } from '@/lib/validators';

function downloadCsv(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function DishesClient({
  outletId,
  outletCode,
  categories,
  items,
}: {
  outletId: string;
  outletCode: string;
  categories: Array<{ id: string; name: string }>;
  items: DishRow[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [pendingDelete, setPendingDelete] = useState<DishRow | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (categoryFilter !== 'ALL' && item.categoryId !== categoryFilter) return false;
      if (
        q &&
        !item.name.toLowerCase().includes(q) &&
        !item.categoryName.toLowerCase().includes(q) &&
        !(item.shortCode ?? '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [items, search, categoryFilter]);

  function handleDelete(item: DishRow) {
    startTransition(async () => {
      const res = await deleteMenuItemAction(outletId, item.id);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(res.message ?? 'Dish removed.');
      router.refresh();
    });
  }

  function handleExportCsv() {
    const header = 'name,short_code,category,dietary_type,price_inr,gst_percent,tax_mode,kitchen_station';
    const rows = items.map((i) =>
      [
        csvEscape(i.name),
        csvEscape(i.shortCode ?? ''),
        csvEscape(i.categoryName),
        csvEscape(i.dietaryType),
        (Number(i.basePriceMinor) / 100).toFixed(2),
        (Number(i.gstRateBps) / 100).toFixed(2),
        i.isTaxInclusive === true ? 'INCLUSIVE' : i.isTaxInclusive === false ? 'EXCLUSIVE' : 'DEFAULT',
        csvEscape(i.kitchenStation),
      ].join(','),
    );
    downloadCsv(`menu-${outletCode.toLowerCase()}.csv`, [header, ...rows].join('\n'));
  }

  function handleTemplateCsv() {
    const header = 'name,short_code,category,dietary_type,price_inr,gst_percent,tax_mode,kitchen_station';
    const sample = 'Paneer Butter Masala,PBM,Main Course,VEG,280.00,5.00,DEFAULT,KITCHEN';
    downloadCsv('menu-template.csv', [header, sample].join('\n'));
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-1 flex-col gap-2 sm:flex-row sm:items-center">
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
            <SelectTrigger className="w-full sm:w-44">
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
        </div>

        <div className="flex items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline">
                <HugeiconsIcon icon={Download01Icon} />
                CSV
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={handleExportCsv}>
                <HugeiconsIcon icon={Download01Icon} />
                Export menu
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={handleTemplateCsv}>
                <HugeiconsIcon icon={File01Icon} />
                Download template
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {categories.length === 0 ? (
            <Button disabled title="Add a category before creating dishes">
              <HugeiconsIcon icon={Add01Icon} />
              Add dish
            </Button>
          ) : (
            <Button asChild>
              <Link href="/menu/dishes/new">
                <HugeiconsIcon icon={Add01Icon} />
                Add dish
              </Link>
            </Button>
          )}
        </div>
      </div>

      <div className="rounded-lg border">
        <Table className="min-w-[680px] table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead className="w-10 text-center" />
              <TableHead>Dish</TableHead>
              <TableHead className="w-40">Category</TableHead>
              <TableHead className="w-28 text-right">Price</TableHead>
              <TableHead className="w-28">Tax</TableHead>
              <TableHead className="w-32">Station</TableHead>
              <TableHead className="w-12 text-center" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-10 text-center text-muted-foreground">
                  {items.length === 0
                    ? categories.length === 0
                      ? 'Create a category first before adding dishes.'
                      : 'No dishes configured yet.'
                    : 'No dishes match your filter.'}
                </TableCell>
              </TableRow>
            ) : (
              filtered.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="text-center">
                    <DietaryIcon type={item.dietaryType} className="mx-auto" />
                  </TableCell>
                  <TableCell className="truncate font-medium" title={item.name}>
                    {item.name}
                  </TableCell>
                  <TableCell className="truncate text-muted-foreground" title={item.categoryName}>
                    {item.categoryName}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatINR(item.basePriceMinor)}
                  </TableCell>
                  <TableCell className="truncate tabular-nums text-muted-foreground">
                    {formatTaxSummary(item.gstRateBps, item.isTaxInclusive)}
                  </TableCell>
                  <TableCell
                    className="truncate text-muted-foreground"
                    title={item.kitchenStationName}
                  >
                    {item.kitchenStationName}
                  </TableCell>
                  <TableCell className="text-center">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          disabled={isPending}
                          aria-label={`Actions for ${item.name}`}
                        >
                          <HugeiconsIcon icon={MoreHorizontalIcon} />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem asChild>
                          <Link href={`/menu/dishes/${item.id}`}>
                            <HugeiconsIcon icon={Edit02Icon} />
                            Edit dish
                          </Link>
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          onSelect={() => setPendingDelete(item)}
                        >
                          <HugeiconsIcon icon={Delete02Icon} />
                          Delete dish
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(next) => {
          if (!next) setPendingDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete dish?</AlertDialogTitle>
            <AlertDialogDescription>
              This will remove{' '}
              <span className="font-medium text-foreground">{pendingDelete?.name}</span> from the
              menu and hide it from POS screens.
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
              Delete dish
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
