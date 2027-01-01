'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  Add01Icon,
  Cancel01Icon,
  Delete02Icon,
  Edit02Icon,
} from '@hugeicons/core-free-icons';
import {
  createAddonGroupAction,
  createAddonOptionAction,
  createVariationTemplateAction,
  deleteAddonGroupAction,
  deleteAddonOptionAction,
  deleteVariationTemplateAction,
  updateAddonGroupAction,
  updateAddonOptionAction,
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

type DietType = 'VEG' | 'NON_VEG' | 'EGG';

interface AddonGroupRow {
  id: string;
  name: string;
  description: string;
  isRequired: boolean;
  minChoices: number;
  maxChoices: number | null;
  allowRepeat: boolean;
  maxQtyPerOption: number | null;
  displayOrder: number;
  usedByCount: number;
}

interface AddonOptionRow {
  id: string;
  addonGroupId: string;
  name: string;
  shortCode: string | null;
  dietaryType: string;
  priceMinor: number;
  isDefault: boolean;
  isAvailable: boolean;
}

interface VariationTemplateRow {
  id: string;
  department: string;
  name: string;
  displayOrder: number;
}

function formatGroupRules(g: AddonGroupRow): string {
  const min = g.minChoices > 0 ? g.minChoices : g.isRequired ? 1 : 0;
  const parts: string[] = [];
  if (min > 0 && g.maxChoices !== null && min === g.maxChoices) {
    parts.push(`Pick exactly ${min}`);
  } else if (min > 0 && g.maxChoices !== null) {
    parts.push(`Pick ${min}–${g.maxChoices}`);
  } else if (min > 0) {
    parts.push(`Min ${min}`);
  } else {
    parts.push('Optional');
    if (g.maxChoices !== null) parts.push(`Max ${g.maxChoices}`);
  }
  if (g.allowRepeat) {
    parts.push(g.maxQtyPerOption ? `Repeatable (≤${g.maxQtyPerOption})` : 'Repeatable');
  }
  return parts.join(' · ');
}

export function AddonsClient({
  outletId,
  groups,
  options,
  variationTemplates,
}: {
  outletId: string;
  groups: AddonGroupRow[];
  options: AddonOptionRow[];
  variationTemplates: VariationTemplateRow[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  // Group create / edit modal
  const [groupOpen, setGroupOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<AddonGroupRow | null>(null);
  const [groupName, setGroupName] = useState('');
  const [groupDesc, setGroupDesc] = useState('');
  const [minChoices, setMinChoices] = useState('0');
  const [maxChoices, setMaxChoices] = useState('');
  const [allowRepeat, setAllowRepeat] = useState(false);
  const [maxQtyPerOption, setMaxQtyPerOption] = useState('10');

  // Option edit modal
  const [editingOption, setEditingOption] = useState<AddonOptionRow | null>(null);
  const [optName, setOptName] = useState('');
  const [optCode, setOptCode] = useState('');
  const [optPrice, setOptPrice] = useState('');
  const [optDiet, setOptDiet] = useState<DietType>('VEG');
  const [optDefault, setOptDefault] = useState(false);

  // Variation template form
  const [tplDept, setTplDept] = useState('Portion');
  const [tplName, setTplName] = useState('');

  const [optionDrafts, setOptionDrafts] = useState<
    Record<string, { name: string; price: string; diet: DietType }>
  >({});
  const [pendingDelete, setPendingDelete] = useState<
    | { kind: 'group'; id: string; name: string }
    | { kind: 'option'; id: string; name: string; groupName: string }
    | { kind: 'template'; id: string; name: string }
    | null
  >(null);

  const templatesByDept = useMemo(() => {
    const map = new Map<string, VariationTemplateRow[]>();
    for (const t of variationTemplates) {
      const list = map.get(t.department) ?? [];
      list.push(t);
      map.set(t.department, list);
    }
    return Array.from(map.entries());
  }, [variationTemplates]);

  function openCreateGroup() {
    setEditingGroup(null);
    setGroupName('');
    setGroupDesc('');
    setMinChoices('0');
    setMaxChoices('');
    setAllowRepeat(false);
    setMaxQtyPerOption('10');
    setGroupOpen(true);
  }

  function openEditGroup(group: AddonGroupRow) {
    setEditingGroup(group);
    setGroupName(group.name);
    setGroupDesc(group.description ?? '');
    setMinChoices(String(group.minChoices > 0 ? group.minChoices : group.isRequired ? 1 : 0));
    setMaxChoices(group.maxChoices === null ? '' : String(group.maxChoices));
    setAllowRepeat(group.allowRepeat);
    setMaxQtyPerOption(String(group.maxQtyPerOption ?? 10));
    setGroupOpen(true);
  }

  function openEditOption(opt: AddonOptionRow) {
    setEditingOption(opt);
    setOptName(opt.name);
    setOptCode(opt.shortCode ?? '');
    setOptPrice((opt.priceMinor / 100).toFixed(2));
    setOptDiet((opt.dietaryType as DietType) || 'VEG');
    setOptDefault(opt.isDefault);
  }

  function handleSaveGroup(e: React.FormEvent) {
    e.preventDefault();
    if (!groupName.trim()) return;
    const min = Math.max(0, Number(minChoices) || 0);
    const max = maxChoices.trim() ? Number(maxChoices) : null;
    const perOpt = allowRepeat ? Math.max(1, Math.min(50, Number(maxQtyPerOption) || 10)) : null;
    startTransition(async () => {
      const payload = {
        outletId,
        name: groupName.trim(),
        description: groupDesc.trim(),
        minChoices: min,
        maxChoices: max,
        allowRepeat,
        maxQtyPerOption: perOpt,
      };
      const res = editingGroup
        ? await updateAddonGroupAction({ ...payload, groupId: editingGroup.id })
        : await createAddonGroupAction(payload);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setGroupOpen(false);
      toast.success(res.message ?? (editingGroup ? 'Add-on group updated.' : 'Add-on group created.'));
      router.refresh();
    });
  }

  function handleSaveOption(e: React.FormEvent) {
    e.preventDefault();
    if (!editingOption || !optName.trim()) return;
    startTransition(async () => {
      const res = await updateAddonOptionAction({
        outletId,
        addonGroupId: editingOption.addonGroupId,
        optionId: editingOption.id,
        name: optName.trim(),
        shortCode: optCode.trim() || null,
        dietaryType: optDiet,
        priceMinor: parsePaiseFromRupees(optPrice || '0'),
        isDefault: optDefault,
      });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setEditingOption(null);
      toast.success(res.message ?? 'Option updated.');
      router.refresh();
    });
  }

  function handleAddOption(e: React.FormEvent, groupId: string) {
    e.preventDefault();
    const draft = optionDrafts[groupId] ?? { name: '', price: '', diet: 'VEG' };
    if (!draft.name.trim()) return;
    startTransition(async () => {
      const res = await createAddonOptionAction({
        outletId,
        addonGroupId: groupId,
        name: draft.name.trim(),
        dietaryType: draft.diet,
        priceMinor: parsePaiseFromRupees(draft.price || '0'),
      });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setOptionDrafts((prev) => ({ ...prev, [groupId]: { name: '', price: '', diet: 'VEG' } }));
      toast.success(res.message ?? 'Option added.');
      router.refresh();
    });
  }

  function handleCreateTemplate(e: React.FormEvent) {
    e.preventDefault();
    if (!tplDept.trim() || !tplName.trim()) return;
    startTransition(async () => {
      const res = await createVariationTemplateAction({
        outletId,
        department: tplDept.trim(),
        name: tplName.trim(),
      });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setTplName('');
      toast.success(res.message ?? 'Variation template added.');
      router.refresh();
    });
  }

  return (
    <Tabs defaultValue="addons" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <TabsList>
          <TabsTrigger value="addons">Add-on Groups ({groups.length})</TabsTrigger>
          <TabsTrigger value="variations">Variation Library ({variationTemplates.length})</TabsTrigger>
        </TabsList>

        <Button onClick={openCreateGroup}>
          <HugeiconsIcon icon={Add01Icon} />
          New add-on group
        </Button>
      </div>

      <TabsContent value="addons" className="space-y-4">
        {groups.length === 0 ? (
          <div className="rounded-lg border border-dashed py-12 text-center text-sm text-muted-foreground">
            No add-on groups yet. Create one to manage reusable toppings and extras.
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {groups.map((group) => {
              const groupOptions = options.filter((o) => o.addonGroupId === group.id);
              const draft = optionDrafts[group.id] ?? { name: '', price: '', diet: 'VEG' };
              return (
                <Card key={group.id}>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      <span className="truncate" title={group.name}>
                        {group.name}
                      </span>
                      <Badge variant="outline" className="shrink-0 font-normal">
                        {group.usedByCount} {group.usedByCount === 1 ? 'dish' : 'dishes'}
                      </Badge>
                    </CardTitle>
                    <CardDescription>
                      {formatGroupRules(group)}
                      {group.description ? ` · ${group.description}` : ''}
                    </CardDescription>
                    <CardAction className="flex items-center gap-0.5">
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        disabled={isPending}
                        onClick={() => openEditGroup(group)}
                        aria-label={`Edit ${group.name}`}
                      >
                        <HugeiconsIcon icon={Edit02Icon} className="text-muted-foreground" />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        disabled={isPending}
                        onClick={() =>
                          setPendingDelete({ kind: 'group', id: group.id, name: group.name })
                        }
                        aria-label={`Remove ${group.name}`}
                      >
                        <HugeiconsIcon icon={Delete02Icon} className="text-muted-foreground" />
                      </Button>
                    </CardAction>
                  </CardHeader>

                  <CardContent className="flex-1 space-y-2">
                    {groupOptions.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No options added yet.</p>
                    ) : (
                      <div className="divide-y">
                        {groupOptions.map((opt) => (
                          <div key={opt.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                            <div className="flex min-w-0 items-center gap-2">
                              <DietaryIcon type={opt.dietaryType} />
                              <span className="truncate" title={opt.name}>
                                {opt.name}
                              </span>
                              {opt.shortCode && (
                                <span className="shrink-0 font-mono text-xs text-muted-foreground">
                                  #{opt.shortCode}
                                </span>
                              )}
                              {opt.isDefault && (
                                <span className="shrink-0 text-xs text-muted-foreground">Default</span>
                              )}
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <span className="tabular-nums text-muted-foreground">
                                {formatINR(opt.priceMinor)}
                              </span>
                              <Button
                                type="button"
                                size="icon-sm"
                                variant="ghost"
                                className="size-6"
                                disabled={isPending}
                                onClick={() => openEditOption(opt)}
                                aria-label={`Edit ${opt.name}`}
                              >
                                <HugeiconsIcon icon={Edit02Icon} className="size-3.5 text-muted-foreground" />
                              </Button>
                              <Button
                                type="button"
                                size="icon-sm"
                                variant="ghost"
                                className="size-6"
                                disabled={isPending}
                                onClick={() =>
                                  setPendingDelete({
                                    kind: 'option',
                                    id: opt.id,
                                    name: opt.name,
                                    groupName: group.name,
                                  })
                                }
                                aria-label={`Remove ${opt.name}`}
                              >
                                <HugeiconsIcon icon={Cancel01Icon} className="size-3.5 text-muted-foreground" />
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </CardContent>

                  <CardFooter className="border-t pt-4">
                    <form
                      onSubmit={(e) => handleAddOption(e, group.id)}
                      className="flex w-full items-center gap-2"
                    >
                      <Select
                        value={draft.diet}
                        onValueChange={(v) =>
                          setOptionDrafts((prev) => ({
                            ...prev,
                            [group.id]: { ...draft, diet: v as DietType },
                          }))
                        }
                      >
                        <SelectTrigger className="w-24 shrink-0" aria-label="Dietary type">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="VEG">Veg</SelectItem>
                          <SelectItem value="NON_VEG">Non-Veg</SelectItem>
                          <SelectItem value="EGG">Egg</SelectItem>
                        </SelectContent>
                      </Select>
                      <Input
                        placeholder="Option name"
                        value={draft.name}
                        onChange={(e) =>
                          setOptionDrafts((prev) => ({
                            ...prev,
                            [group.id]: { ...draft, name: e.target.value },
                          }))
                        }
                      />
                      <Input
                        type="number"
                        min={0}
                        step="0.01"
                        placeholder="₹"
                        className="w-20 shrink-0 text-right tabular-nums"
                        value={draft.price}
                        onChange={(e) =>
                          setOptionDrafts((prev) => ({
                            ...prev,
                            [group.id]: { ...draft, price: e.target.value },
                          }))
                        }
                      />
                      <Button
                        type="submit"
                        variant="secondary"
                        disabled={isPending || !draft.name.trim()}
                      >
                        Add
                      </Button>
                    </form>
                  </CardFooter>
                </Card>
              );
            })}
          </div>
        )}
      </TabsContent>

      <TabsContent value="variations" className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>Reusable Variation Templates</CardTitle>
            <CardDescription>
              Define standard sizes and portions once (e.g. Portion: Half, Full · Pizza Size: Small, Medium, Large) so dish setup and reporting stay consistent.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <form onSubmit={handleCreateTemplate} className="flex flex-wrap items-end gap-2">
              <div className="space-y-1.5">
                <Label htmlFor="tpl-dept">Department</Label>
                <Input
                  id="tpl-dept"
                  value={tplDept}
                  onChange={(e) => setTplDept(e.target.value)}
                  placeholder="Portion, Pizza Size, Drink"
                  className="w-48"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tpl-name">Variation name</Label>
                <Input
                  id="tpl-name"
                  value={tplName}
                  onChange={(e) => setTplName(e.target.value)}
                  placeholder="Half, Full, Medium 10&quot;"
                  className="w-56"
                  required
                />
              </div>
              <Button type="submit" disabled={isPending || !tplDept.trim() || !tplName.trim()}>
                <HugeiconsIcon icon={Add01Icon} />
                Add template
              </Button>
            </form>

            {templatesByDept.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                No templates yet. Add common sizes above to quickly apply them on any dish.
              </p>
            ) : (
              <div className="space-y-3">
                {templatesByDept.map(([dept, list]) => (
                  <div key={dept} className="space-y-2 rounded-lg border p-3">
                    <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {dept}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {list.map((tpl) => (
                        <Badge key={tpl.id} variant="secondary" className="gap-1.5 py-1 pl-2.5 pr-1">
                          {tpl.name}
                          <button
                            type="button"
                            className="rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
                            aria-label={`Remove ${tpl.name}`}
                            onClick={() =>
                              setPendingDelete({
                                kind: 'template',
                                id: tpl.id,
                                name: `${tpl.department} · ${tpl.name}`,
                              })
                            }
                          >
                            <HugeiconsIcon icon={Cancel01Icon} className="size-3" />
                          </button>
                        </Badge>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </TabsContent>

      {/* Group Create / Edit Dialog */}
      <Dialog open={groupOpen} onOpenChange={setGroupOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingGroup ? 'Edit add-on group' : 'Create add-on group'}</DialogTitle>
            <DialogDescription>
              Set default selection rules here. You can override min/max/repeat per dish or variation when attaching the group.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveGroup} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="addon-group-name">Group name</Label>
              <Input
                id="addon-group-name"
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder="Extra Toppings, Crust Choice"
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="addon-group-desc">POS prompt / note (optional)</Label>
              <Input
                id="addon-group-desc"
                value={groupDesc}
                onChange={(e) => setGroupDesc(e.target.value)}
                placeholder="e.g. Ask guest for preferred spice/crust"
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="addon-min-choices">Min choices (0 = optional)</Label>
                <Input
                  id="addon-min-choices"
                  type="number"
                  min={0}
                  max={50}
                  value={minChoices}
                  onChange={(e) => setMinChoices(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="addon-max-choices">Max choices</Label>
                <Input
                  id="addon-max-choices"
                  type="number"
                  min={1}
                  max={50}
                  value={maxChoices}
                  onChange={(e) => setMaxChoices(e.target.value)}
                  placeholder="Unlimited"
                />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="addon-repeat"
                checked={allowRepeat}
                onCheckedChange={(checked) => setAllowRepeat(checked === true)}
              />
              <Label htmlFor="addon-repeat">Allow selecting the same option multiple times</Label>
            </div>
            {allowRepeat && (
              <div className="space-y-2">
                <Label htmlFor="addon-max-per-opt">Max quantity per option</Label>
                <Input
                  id="addon-max-per-opt"
                  type="number"
                  min={1}
                  max={50}
                  value={maxQtyPerOption}
                  onChange={(e) => setMaxQtyPerOption(e.target.value)}
                  className="w-32"
                />
              </div>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setGroupOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={isPending || !groupName.trim()}>
                {editingGroup ? 'Save changes' : 'Create group'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Option Edit Dialog */}
      <Dialog
        open={editingOption !== null}
        onOpenChange={(open) => {
          if (!open) setEditingOption(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit option</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveOption} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="edit-opt-name">Option name</Label>
                <Input
                  id="edit-opt-name"
                  value={optName}
                  onChange={(e) => setOptName(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-opt-code">Short code</Label>
                <Input
                  id="edit-opt-code"
                  value={optCode}
                  onChange={(e) => setOptCode(e.target.value)}
                  placeholder="Optional"
                />
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="edit-opt-diet">Dietary type</Label>
                <Select value={optDiet} onValueChange={(v) => setOptDiet(v as DietType)}>
                  <SelectTrigger id="edit-opt-diet">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="VEG">Veg</SelectItem>
                    <SelectItem value="NON_VEG">Non-Veg</SelectItem>
                    <SelectItem value="EGG">Egg</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-opt-price">Extra price (₹)</Label>
                <Input
                  id="edit-opt-price"
                  type="number"
                  min={0}
                  step="0.01"
                  value={optPrice}
                  onChange={(e) => setOptPrice(e.target.value)}
                  required
                />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox
                id="edit-opt-default"
                checked={optDefault}
                onCheckedChange={(checked) => setOptDefault(checked === true)}
              />
              <Label htmlFor="edit-opt-default">Pre-select by default on POS</Label>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditingOption(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={isPending || !optName.trim()}>
                Save changes
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation */}
      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(next) => {
          if (!next) setPendingDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingDelete?.kind === 'group'
                ? 'Delete add-on group?'
                : pendingDelete?.kind === 'template'
                  ? 'Delete variation template?'
                  : 'Remove option?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete?.kind === 'group' ? (
                <>
                  This will remove{' '}
                  <span className="font-medium text-foreground">{pendingDelete.name}</span>, unlink
                  it from all dishes, and stop offering its options on POS.
                </>
              ) : pendingDelete?.kind === 'template' ? (
                <>
                  This will remove{' '}
                  <span className="font-medium text-foreground">{pendingDelete.name}</span> from the
                  library. Existing dish variations keep their names and prices.
                </>
              ) : (
                <>
                  This will remove{' '}
                  <span className="font-medium text-foreground">{pendingDelete?.name}</span> from{' '}
                  <span className="font-medium text-foreground">{pendingDelete?.groupName}</span>.
                </>
              )}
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
                startTransition(async () => {
                  const res =
                    target.kind === 'group'
                      ? await deleteAddonGroupAction(outletId, target.id)
                      : target.kind === 'template'
                        ? await deleteVariationTemplateAction(outletId, target.id)
                        : await deleteAddonOptionAction(outletId, target.id);
                  if (!res.ok) {
                    toast.error(res.error);
                    return;
                  }
                  toast.success(res.message ?? 'Removed.');
                  router.refresh();
                });
              }}
            >
              Confirm delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Tabs>
  );
}
