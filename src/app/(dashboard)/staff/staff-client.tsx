'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  createUserWithOutletAccessAction,
  removeOutletAccessAction,
  setUserGlobalActiveAction,
  setUserPosPinAction,
  updateUserAccountSettingsAction,
  upsertOutletAccessAction,
} from '@/app/actions/staff-actions';
import { PERMISSION_REGISTRY, ROLE_PRESETS } from '@/lib/permissions';
import { formatINR, parseBpsFromPercent, parsePaiseFromRupees } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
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
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';

export interface ManageableOutlet {
  outletId: string;
  outletCode: string;
  tradeName: string;
  city: string;
  isOwner: boolean;
  permissions: string[];
  maxDiscountBps: number;
  maxVoidMinor: number;
}

export interface MemberOutletAccess {
  outletId: string;
  outletCode: string;
  tradeName: string;
  title: string;
  maxDiscountBps: number;
  maxVoidMinor: number;
  isActive: boolean;
  permissions: string[];
  hasWebAccess: boolean;
  hasPosAccess: boolean;
}

export interface MemberView {
  userId: string;
  username: string;
  fullName: string;
  email: string;
  hasRealEmail: boolean;
  phone: string | null;
  isOwner: boolean;
  canAccessMultipleOutlets: boolean;
  primaryOutletId: string | null;
  hasPosPin: boolean;
  isActive: boolean;
  outletAccess: MemberOutletAccess[];
}

const GROUPS = Array.from(new Set(PERMISSION_REGISTRY.map((p) => p.category)));

export function StaffClient({
  activeOutletId,
  actorUserId,
  actorCanMultiOutlet,
  manageableOutlets,
  members,
  defaultTab = 'members',
}: {
  activeOutletId: string;
  actorUserId: string;
  actorCanMultiOutlet: boolean;
  manageableOutlets: ManageableOutlet[];
  members: MemberView[];
  defaultTab?: 'members' | 'roles';
}) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);

  // Add Member dialog state
  const [addOpen, setAddOpen] = useState(false);
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [newPosPin, setNewPosPin] = useState('');
  const [newOutletId, setNewOutletId] = useState(activeOutletId);
  const [newMultiOutlet, setNewMultiOutlet] = useState(false);
  const [newTitle, setNewTitle] = useState('Biller');
  const [newDiscPct, setNewDiscPct] = useState('10');
  const [newVoidRs, setNewVoidRs] = useState('0');
  const [newPerms, setNewPerms] = useState<Set<string>>(
    () => new Set(ROLE_PRESETS.find((p) => p.id === 'biller')?.permissions ?? []),
  );

  // Manage Outlets & Permissions dialog state
  const [managingUser, setManagingUser] = useState<MemberView | null>(null);
  const [mOutletId, setMOutletId] = useState('');
  const [mTitle, setMTitle] = useState('Staff');
  const [mActive, setMActive] = useState(true);
  const [mDiscPct, setMDiscPct] = useState('0');
  const [mVoidRs, setMVoidRs] = useState('0');
  const [mPerms, setMPerms] = useState<Set<string>>(new Set());
  const [mMultiOutlet, setMMultiOutlet] = useState(false);
  const [mPrimaryOutletId, setMPrimaryOutletId] = useState('');
  const [mResetPassword, setMResetPassword] = useState('');
  const [mNewPosPin, setMNewPosPin] = useState('');

  const actorOutletForNew = useMemo(
    () => manageableOutlets.find((o) => o.outletId === newOutletId) ?? manageableOutlets[0],
    [manageableOutlets, newOutletId],
  );

  const actorOutletForManage = useMemo(
    () => manageableOutlets.find((o) => o.outletId === mOutletId) ?? manageableOutlets[0],
    [manageableOutlets, mOutletId],
  );

  function applyPresetToNew(presetId: string) {
    const preset = ROLE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setNewTitle(preset.label.replace(/\s*\(.*\)$/, ''));
    setNewDiscPct(String(preset.maxDiscountBps / 100));
    setNewVoidRs(String(preset.maxVoidMinor / 100));
    const allowed = actorOutletForNew?.isOwner
      ? preset.permissions
      : preset.permissions.filter((p) => actorOutletForNew?.permissions.includes(p));
    setNewPerms(new Set(allowed));
  }

  function applyPresetToManage(presetId: string) {
    const preset = ROLE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setMTitle(preset.label.replace(/\s*\(.*\)$/, ''));
    setMDiscPct(String(preset.maxDiscountBps / 100));
    setMVoidRs(String(preset.maxVoidMinor / 100));
    const allowed = actorOutletForManage?.isOwner
      ? preset.permissions
      : preset.permissions.filter((p) => actorOutletForManage?.permissions.includes(p));
    setMPerms(new Set(allowed));
  }

  function loadManageOutletForm(user: MemberView, outletId: string) {
    setMOutletId(outletId);
    const existing = user.outletAccess.find((a) => a.outletId === outletId);
    if (existing) {
      setMTitle(existing.title);
      setMActive(existing.isActive);
      setMDiscPct(String(existing.maxDiscountBps / 100));
      setMVoidRs(String(existing.maxVoidMinor / 100));
      setMPerms(new Set(existing.permissions));
    } else {
      setMTitle('Staff');
      setMActive(true);
      setMDiscPct('0');
      setMVoidRs('0');
      setMPerms(new Set());
    }
  }

  function openManage(user: MemberView) {
    setManagingUser(user);
    setMMultiOutlet(user.canAccessMultipleOutlets);
    setMPrimaryOutletId(
      user.primaryOutletId ?? user.outletAccess[0]?.outletId ?? activeOutletId,
    );
    setMResetPassword('');
    setMNewPosPin('');
    const initialOutletId = user.outletAccess[0]?.outletId ?? activeOutletId;
    loadManageOutletForm(user, initialOutletId);
  }

  function copyFromOutlet(sourceOutletId: string) {
    if (!managingUser) return;
    const src = managingUser.outletAccess.find((a) => a.outletId === sourceOutletId);
    if (!src) return;
    setMTitle(src.title);
    setMDiscPct(String(src.maxDiscountBps / 100));
    setMVoidRs(String(src.maxVoidMinor / 100));
    const allowed = actorOutletForManage?.isOwner
      ? src.permissions
      : src.permissions.filter((p) => actorOutletForManage?.permissions.includes(p));
    setMPerms(new Set(allowed));
    toast.success(`Copied permissions from ${src.tradeName}. Click Save to apply.`);
  }

  function toggleSet(
    setter: React.Dispatch<React.SetStateAction<Set<string>>>,
    code: string,
  ) {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  }

  async function handleAddMember(e: React.FormEvent) {
    e.preventDefault();
    const wantsWeb = newPerms.has('web.access');
    const wantsPos = newPerms.has('pos.access');
    if (wantsPos && !/^\d{6}$/.test(newPosPin)) {
      toast.error('Enter a strictly 6-digit numeric POS PIN.');
      return;
    }
    if (wantsWeb && password.length < 8) {
      toast.error('Enter a web dashboard password (min 8 characters).');
      return;
    }
    setSubmitting(true);
    const res = await createUserWithOutletAccessAction({
      outletId: newOutletId,
      fullName,
      username: username || undefined,
      email: email || undefined,
      phone: phone || undefined,
      password: password || undefined,
      posPin: newPosPin || undefined,
      canAccessMultipleOutlets: newMultiOutlet,
      title: newTitle,
      permissions: Array.from(newPerms),
      maxDiscountBps: parseBpsFromPercent(newDiscPct),
      maxVoidMinor: parsePaiseFromRupees(newVoidRs),
    });
    setSubmitting(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success(res.message ?? 'Member created.');
    setAddOpen(false);
    setFullName('');
    setUsername('');
    setEmail('');
    setPhone('');
    setPassword('');
    setNewPosPin('');
    setNewMultiOutlet(false);
    router.refresh();
  }

  async function handleSavePosPin() {
    if (!managingUser) return;
    if (!/^\d{6}$/.test(mNewPosPin)) {
      toast.error('POS PIN must be strictly 6 numeric digits.');
      return;
    }
    setSubmitting(true);
    const res = await setUserPosPinAction({ userId: managingUser.userId, pin: mNewPosPin });
    setSubmitting(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success(res.message ?? 'POS PIN updated.');
    setMNewPosPin('');
    setManagingUser((prev) => (prev ? { ...prev, hasPosPin: true } : null));
    router.refresh();
  }

  async function handleSaveOutletAccess(e: React.FormEvent) {
    e.preventDefault();
    if (!managingUser) return;
    setSubmitting(true);
    const res = await upsertOutletAccessAction({
      userId: managingUser.userId,
      outletId: mOutletId,
      title: mTitle,
      isActive: mActive,
      maxDiscountBps: parseBpsFromPercent(mDiscPct),
      maxVoidMinor: parsePaiseFromRupees(mVoidRs),
      permissions: Array.from(mPerms),
    });
    setSubmitting(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success(res.message ?? 'Saved outlet access.');
    setManagingUser(null);
    router.refresh();
  }

  async function handleRemoveFromOutlet() {
    if (!managingUser) return;
    setSubmitting(true);
    const res = await removeOutletAccessAction({
      userId: managingUser.userId,
      outletId: mOutletId,
    });
    setSubmitting(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success(res.message ?? 'Removed from outlet.');
    setManagingUser(null);
    router.refresh();
  }

  async function handleSaveAccountSettings() {
    if (!managingUser) return;
    setSubmitting(true);
    const res = await updateUserAccountSettingsAction({
      userId: managingUser.userId,
      canAccessMultipleOutlets: mMultiOutlet,
      primaryOutletId: mPrimaryOutletId || null,
      newPassword: mResetPassword || undefined,
    });
    setSubmitting(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success(res.message ?? 'Account settings saved.');
    setMResetPassword('');
    setManagingUser((prev) =>
      prev
        ? {
            ...prev,
            canAccessMultipleOutlets: mMultiOutlet,
            primaryOutletId: mPrimaryOutletId || null,
          }
        : null,
    );
    router.refresh();
  }

  async function handleGlobalToggle(user: MemberView) {
    setSubmitting(true);
    const res = await setUserGlobalActiveAction({
      userId: user.userId,
      isActive: !user.isActive,
    });
    setSubmitting(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success(res.message ?? 'Updated account status.');
    setManagingUser(null);
    router.refresh();
  }

  function renderPermGrid(
    selected: Set<string>,
    onToggle: (code: string) => void,
    actorOutlet: ManageableOutlet | undefined,
  ) {
    return (
      <div className="max-h-72 space-y-4 overflow-y-auto rounded-lg border p-3">
        {GROUPS.map((group) => (
          <div key={group} className="space-y-2">
            <div className="text-xs font-semibold text-muted-foreground uppercase">{group}</div>
            <div className="grid gap-2 sm:grid-cols-2">
              {PERMISSION_REGISTRY.filter((p) => p.category === group).map((perm) => {
                const allowed =
                  actorOutlet?.isOwner || actorOutlet?.permissions.includes(perm.code);
                return (
                  <label
                    key={perm.code}
                    className={`flex items-start gap-2.5 rounded-md border p-2 text-xs ${
                      allowed ? 'cursor-pointer hover:bg-accent/50' : 'cursor-not-allowed opacity-50'
                    }`}
                  >
                    <Checkbox
                      checked={selected.has(perm.code)}
                      disabled={!allowed}
                      onCheckedChange={() => {
                        if (allowed) onToggle(perm.code);
                      }}
                      className="mt-0.5"
                    />
                    <div className="space-y-0.5">
                      <div className="leading-none font-medium">{perm.label}</div>
                      <div className="text-[11px] text-muted-foreground">{perm.description}</div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <Tabs defaultValue={defaultTab}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <TabsList>
          <TabsTrigger value="members">Team Roster ({members.length})</TabsTrigger>
          <TabsTrigger value="roles">Presets &amp; Permissions ({ROLE_PRESETS.length})</TabsTrigger>
        </TabsList>

        <Dialog open={addOpen} onOpenChange={setAddOpen}>
          <DialogTrigger asChild>
            <Button size="sm">Add Member</Button>
          </DialogTrigger>
          <DialogContent className="sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>Create Universal Account</DialogTitle>
              <DialogDescription>
                One login works across Web and POS based strictly on permissions. Web-only users are never synced to POS SQLite.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={handleAddMember} className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>Full name</Label>
                  <Input value={fullName} onChange={(e) => setFullName(e.target.value)} required />
                </div>
                <div className="space-y-2">
                  <Label>Username (optional)</Label>
                  <Input
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="auto-generated if blank"
                  />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-2">
                  <Label>Email (optional)</Label>
                  <Input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="Blank = POS-only"
                  />
                </div>
                <div className="space-y-2">
                  <Label>Phone</Label>
                  <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91…" />
                </div>
                <div className="space-y-2">
                  <Label>
                    Web password {newPerms.has('web.access') ? '' : '(optional)'}
                  </Label>
                  <Input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    minLength={8}
                    required={newPerms.has('web.access')}
                    placeholder={newPerms.has('web.access') ? 'Min 8 chars' : 'POS-only if blank'}
                  />
                </div>
                <div className="space-y-2">
                  <Label>
                    POS PIN (6 digits) {newPerms.has('pos.access') ? '' : '(optional)'}
                  </Label>
                  <Input
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    value={newPosPin}
                    onChange={(e) => setNewPosPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    required={newPerms.has('pos.access')}
                    placeholder="6 numeric digits"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between rounded-lg border p-3">
                <div>
                  <div className="text-sm font-medium">Allow multi-outlet access</div>
                  <div className="text-xs text-muted-foreground">
                    First gate: lets this user see &amp; switch across other outlets where they have access.
                  </div>
                </div>
                <Switch
                  checked={newMultiOutlet}
                  disabled={!actorCanMultiOutlet}
                  onCheckedChange={setNewMultiOutlet}
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-2">
                  <Label>Primary outlet</Label>
                  <Select value={newOutletId} onValueChange={setNewOutletId}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {manageableOutlets.map((o) => (
                        <SelectItem key={o.outletId} value={o.outletId}>
                          {o.tradeName}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Apply preset</Label>
                  <Select onValueChange={applyPresetToNew}>
                    <SelectTrigger>
                      <SelectValue placeholder="Choose template…" />
                    </SelectTrigger>
                    <SelectContent>
                      {ROLE_PRESETS.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Role title</Label>
                  <Input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} required />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>Max discount (%)</Label>
                  <Input
                    type="number"
                    step="0.5"
                    min="0"
                    max="100"
                    value={newDiscPct}
                    onChange={(e) => setNewDiscPct(e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Max void amount (₹)</Label>
                  <Input
                    type="number"
                    step="1"
                    min="0"
                    value={newVoidRs}
                    onChange={(e) => setNewVoidRs(e.target.value)}
                  />
                </div>
              </div>

              {renderPermGrid(
                newPerms,
                (code) => toggleSet(setNewPerms, code),
                actorOutletForNew,
              )}

              <DialogFooter>
                <Button type="submit" disabled={submitting}>
                  {submitting ? 'Creating…' : 'Create member'}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </div>

      <TabsContent value="members">
        <Card>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Username</TableHead>
                  <TableHead>Outlets &amp; Permissions</TableHead>
                  <TableHead className="text-center">Account</TableHead>
                  <TableHead className="text-center">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.map((m) => (
                  <TableRow key={m.userId}>
                    <TableCell>
                      <div className="font-medium">
                        {m.fullName}
                        {m.isOwner && (
                          <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                            · Owner
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {m.hasRealEmail ? m.email : 'POS-only (synthetic email)'}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">@{m.username}</TableCell>
                    <TableCell>
                      {m.isOwner ? (
                        <div className="text-sm">
                          All outlets
                          <span className="text-muted-foreground"> · Web + POS</span>
                        </div>
                      ) : (
                        <div className="space-y-1">
                          {m.canAccessMultipleOutlets && (
                            <div className="text-xs text-muted-foreground">Multi-outlet access</div>
                          )}
                          <div className="flex flex-wrap gap-1.5">
                            {m.outletAccess.length === 0 ? (
                              <Badge variant="destructive">No Outlets</Badge>
                            ) : (
                              m.outletAccess.map((oa) => (
                                <Badge
                                  key={oa.outletId}
                                  variant={oa.isActive ? 'outline' : 'destructive'}
                                >
                                  {oa.outletCode}: {oa.title}
                                  {oa.hasWebAccess && oa.hasPosAccess
                                    ? ' (Web+POS)'
                                    : oa.hasWebAccess
                                      ? ' (Web)'
                                      : oa.hasPosAccess
                                        ? ' (POS)'
                                        : ' (None)'}
                                </Badge>
                              ))
                            )}
                          </div>
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-center">
                      {m.isOwner ? (
                        <Badge variant="success">Protected</Badge>
                      ) : m.isActive ? (
                        <Badge variant="success">Active</Badge>
                      ) : (
                        <Badge variant="destructive">Suspended</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-center">
                      {m.isOwner ? (
                        <span className="text-xs text-muted-foreground">Cannot remove</span>
                      ) : (
                        <Button variant="outline" size="sm" onClick={() => openManage(m)}>
                          Manage
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </TabsContent>

      <TabsContent value="roles">
        <div className="space-y-6">
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {ROLE_PRESETS.map((preset) => (
              <Card key={preset.id}>
                <CardHeader>
                  <CardTitle>{preset.label}</CardTitle>
                  <CardDescription>{preset.description}</CardDescription>
                  <CardAction>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {preset.permissions.length} perms
                    </span>
                  </CardAction>
                </CardHeader>
                <CardContent>
                  <div className="space-y-2 text-xs">
                    <div className="flex justify-between text-muted-foreground">
                      <span>Access</span>
                      <span className="font-medium text-foreground">
                        {preset.permissions.includes('web.access') &&
                        preset.permissions.includes('pos.access')
                          ? 'Web + POS'
                          : preset.permissions.includes('web.access')
                            ? 'Web only'
                            : preset.permissions.includes('pos.access')
                              ? 'POS only'
                              : 'None'}
                      </span>
                    </div>
                    <div className="flex justify-between text-muted-foreground">
                      <span>Max Discount</span>
                      <span className="font-medium text-foreground">
                        {preset.maxDiscountBps / 100}%
                      </span>
                    </div>
                    <div className="flex justify-between text-muted-foreground">
                      <span>Max Void</span>
                      <span className="font-medium text-foreground">
                        {formatINR(preset.maxVoidMinor)}
                      </span>
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>

          <Card>
            <CardHeader>
              <CardTitle>All Permission Codes</CardTitle>
              <CardDescription>
                Presets are templates only. Every user holds direct additive permissions per outlet.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {GROUPS.map((group) => (
                <div key={group} className="space-y-2">
                  <div className="text-xs font-semibold text-muted-foreground uppercase">
                    {group}
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {PERMISSION_REGISTRY.filter((p) => p.category === group).map((p) => (
                      <div key={p.code} className="rounded-md border p-2.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium">{p.label}</span>
                          <code className="text-[10px] text-muted-foreground">{p.code}</code>
                        </div>
                        <p className="mt-1 text-[11px] text-muted-foreground">{p.description}</p>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </TabsContent>

      <Dialog open={managingUser !== null} onOpenChange={(o) => !o && setManagingUser(null)}>
        <DialogContent className="sm:max-w-2xl">
          {managingUser && (
            <>
              <DialogHeader>
                <DialogTitle>
                  {managingUser.fullName}{' '}
                  <span className="font-mono text-sm font-normal text-muted-foreground">
                    @{managingUser.username}
                  </span>
                </DialogTitle>
                <DialogDescription>
                  Step 1 controls whether this user can see multiple outlets. Step 2 configures exact permissions per outlet.
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-3 rounded-lg border p-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-medium">Step 1 · Multi-outlet visibility</div>
                    <div className="text-xs text-muted-foreground">
                      When off, web login is locked strictly to the primary outlet.
                    </div>
                  </div>
                  <Switch
                    checked={mMultiOutlet}
                    disabled={!actorCanMultiOutlet}
                    onCheckedChange={setMMultiOutlet}
                  />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Primary outlet</Label>
                    <Select value={mPrimaryOutletId} onValueChange={setMPrimaryOutletId}>
                      <SelectTrigger>
                        <SelectValue placeholder="Choose outlet" />
                      </SelectTrigger>
                      <SelectContent>
                        {managingUser.outletAccess
                          .filter((a) => a.isActive)
                          .map((a) => (
                            <SelectItem key={a.outletId} value={a.outletId}>
                              {manageableOutlets.find((o) => o.outletId === a.outletId)?.tradeName ?? a.tradeName}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Reset web password (optional)</Label>
                    <Input
                      type="password"
                      value={mResetPassword}
                      onChange={(e) => setMResetPassword(e.target.value)}
                      minLength={8}
                      placeholder="Min 8 chars (leave blank to keep)"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-end justify-between gap-2 rounded-md border bg-background p-2.5">
                  <div className="flex-1 min-w-[180px] space-y-1">
                    <div className="flex items-center gap-2">
                      <Label className="text-xs">POS Terminal PIN (6 digits)</Label>
                      <Badge variant={managingUser.hasPosPin ? 'success' : 'secondary'}>
                        {managingUser.hasPosPin ? 'PIN set' : 'No PIN'}
                      </Badge>
                    </div>
                    <Input
                      type="password"
                      inputMode="numeric"
                      maxLength={6}
                      value={mNewPosPin}
                      onChange={(e) => setMNewPosPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="Enter new 6-digit PIN"
                    />
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={submitting || mNewPosPin.length !== 6}
                    onClick={() => void handleSavePosPin()}
                  >
                    {managingUser.hasPosPin ? 'Reset POS PIN' : 'Set POS PIN'}
                  </Button>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  {managingUser.userId !== actorUserId ? (
                    <Button
                      type="button"
                      variant={managingUser.isActive ? 'destructive' : 'outline'}
                      size="sm"
                      disabled={submitting}
                      onClick={() => void handleGlobalToggle(managingUser)}
                    >
                      {managingUser.isActive ? 'Suspend everywhere' : 'Reactivate account'}
                    </Button>
                  ) : (
                    <span className="text-xs text-muted-foreground">Current account</span>
                  )}
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={submitting}
                    onClick={() => void handleSaveAccountSettings()}
                  >
                    Save account settings
                  </Button>
                </div>
              </div>

              <form onSubmit={handleSaveOutletAccess} className="space-y-3">
                <div className="text-sm font-medium">Step 2 · Per-outlet permissions</div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Outlet</Label>
                    <Select
                      value={mOutletId}
                      onValueChange={(oid) => loadManageOutletForm(managingUser, oid)}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {manageableOutlets.map((o) => (
                          <SelectItem key={o.outletId} value={o.outletId}>
                            {o.tradeName} ({o.outletCode})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Apply preset</Label>
                    <Select onValueChange={applyPresetToManage}>
                      <SelectTrigger>
                        <SelectValue placeholder="Template…" />
                      </SelectTrigger>
                      <SelectContent>
                        {ROLE_PRESETS.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Copy from outlet</Label>
                    <Select
                      disabled={
                        managingUser.outletAccess.filter((a) => a.outletId !== mOutletId).length ===
                        0
                      }
                      onValueChange={copyFromOutlet}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Clone…" />
                      </SelectTrigger>
                      <SelectContent>
                        {managingUser.outletAccess
                          .filter((a) => a.outletId !== mOutletId)
                          .map((a) => (
                            <SelectItem key={a.outletId} value={a.outletId}>
                              {a.tradeName} ({a.title})
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-4">
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label className="text-xs">Title at this outlet</Label>
                    <Input value={mTitle} onChange={(e) => setMTitle(e.target.value)} required />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Max discount (%)</Label>
                    <Input
                      type="number"
                      step="0.5"
                      min="0"
                      max="100"
                      value={mDiscPct}
                      onChange={(e) => setMDiscPct(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Max void (₹)</Label>
                    <Input
                      type="number"
                      step="1"
                      min="0"
                      value={mVoidRs}
                      onChange={(e) => setMVoidRs(e.target.value)}
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between rounded-md border px-3 py-2 text-xs">
                  <span>Active on this outlet (revoking keeps other outlets intact)</span>
                  <Switch checked={mActive} onCheckedChange={setMActive} />
                </div>

                {renderPermGrid(
                  mPerms,
                  (code) => toggleSet(setMPerms, code),
                  actorOutletForManage,
                )}

                <DialogFooter className="flex flex-wrap justify-between gap-2">
                  {managingUser.outletAccess.some((a) => a.outletId === mOutletId) &&
                  managingUser.userId !== actorUserId ? (
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      disabled={submitting}
                      onClick={() => void handleRemoveFromOutlet()}
                    >
                      Remove from outlet
                    </Button>
                  ) : (
                    <span />
                  )}
                  <Button type="submit" disabled={submitting}>
                    {submitting ? 'Saving…' : 'Save & sync outlet'}
                  </Button>
                </DialogFooter>
              </form>
            </>
          )}
        </DialogContent>
      </Dialog>
    </Tabs>
  );
}
