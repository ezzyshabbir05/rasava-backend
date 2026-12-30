'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  createUniversalUserAction,
  saveRoleAction,
  updateUniversalUserAction,
} from '@/app/actions/staff-actions';
import { PERMISSION_REGISTRY } from '@/lib/permissions';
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
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export interface RoleView {
  id: string;
  name: string;
  description: string;
  isOwnerRole: boolean;
  permissions: string[];
  maxDiscountBps: number;
  maxVoidMinor: number;
  memberCount: number;
}

export interface MemberView {
  userId: string;
  username: string;
  fullName: string;
  email: string;
  hasRealEmail: boolean;
  phone: string | null;
  roleId: string;
  roleName: string;
  isOwnerRole: boolean;
  hasWebAccess: boolean;
  hasPosAccess: boolean;
  isActive: boolean;
}

const GROUPS = Array.from(new Set(PERMISSION_REGISTRY.map((p) => p.category)));

export function StaffClient({
  outletId,
  actorIsOwner,
  members,
  roles,
  defaultTab = 'members',
}: {
  outletId: string;
  actorIsOwner: boolean;
  members: MemberView[];
  roles: RoleView[];
  defaultTab?: 'members' | 'roles';
}) {
  const router = useRouter();
  const [addOpen, setAddOpen] = useState(false);
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [roleId, setRoleId] = useState(roles.find((r) => !r.isOwnerRole)?.id ?? roles[0]?.id ?? '');
  const [submitting, setSubmitting] = useState(false);

  // Role editor state
  const [roleOpen, setRoleOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<RoleView | null>(null);
  const [rName, setRName] = useState('');
  const [rDesc, setRDesc] = useState('');
  const [rPerms, setRPerms] = useState<Set<string>>(new Set());
  const [rDiscPct, setRDiscPct] = useState('0');
  const [rVoidRs, setRVoidRs] = useState('0');

  async function handleAddMember(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    const res = await createUniversalUserAction({
      outletId,
      roleId,
      fullName,
      username: username || undefined,
      email: email || undefined,
      phone: phone || undefined,
      password,
    });
    setSubmitting(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success(res.message ?? 'Member added.');
    setAddOpen(false);
    setFullName('');
    setUsername('');
    setEmail('');
    setPhone('');
    setPassword('');
    router.refresh();
  }

  async function toggleActive(m: MemberView) {
    const res = await updateUniversalUserAction({
      outletId,
      userId: m.userId,
      isActive: !m.isActive,
    });
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success(m.isActive ? 'User deactivated & signed out.' : 'User reactivated.');
    router.refresh();
  }

  function openNewRole() {
    setEditingRole(null);
    setRName('');
    setRDesc('');
    setRPerms(new Set(['pos.access', 'pos.order']));
    setRDiscPct('0');
    setRVoidRs('0');
    setRoleOpen(true);
  }

  function openEditRole(r: RoleView) {
    setEditingRole(r);
    setRName(r.name);
    setRDesc(r.description);
    setRPerms(new Set(r.permissions));
    setRDiscPct(String(r.maxDiscountBps / 100));
    setRVoidRs(String(r.maxVoidMinor / 100));
    setRoleOpen(true);
  }

  function togglePerm(code: string) {
    setRPerms((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  }

  async function handleSaveRole(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    const res = await saveRoleAction({
      outletId,
      roleId: editingRole?.id,
      name: rName,
      description: rDesc,
      permissions: Array.from(rPerms),
      maxDiscountBps: parseBpsFromPercent(rDiscPct),
      maxVoidMinor: parsePaiseFromRupees(rVoidRs),
    });
    setSubmitting(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success(res.message ?? 'Role saved.');
    setRoleOpen(false);
    router.refresh();
  }

  return (
    <Tabs defaultValue={defaultTab}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <TabsList>
          <TabsTrigger value="members">Team Roster ({members.length})</TabsTrigger>
          <TabsTrigger value="roles">Roles &amp; Permissions ({roles.length})</TabsTrigger>
        </TabsList>

        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={openNewRole}>
            New Role
          </Button>
          <Dialog open={addOpen} onOpenChange={setAddOpen}>
            <DialogTrigger asChild>
              <Button size="sm">Add Member</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Create Universal User</DialogTitle>
                <DialogDescription>
                  One account works on both the web dashboard and offline POS based on the role&apos;s permissions. Leave email blank for POS-only staff.
                </DialogDescription>
              </DialogHeader>
              <form onSubmit={handleAddMember} className="space-y-4">
                <div className="space-y-2">
                  <Label>Full name</Label>
                  <Input value={fullName} onChange={(e) => setFullName(e.target.value)} required />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label>Username (optional)</Label>
                    <Input
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="auto-generated if blank"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>Phone</Label>
                    <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91…" />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>Email (optional)</Label>
                  <Input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="Blank creates synthetic internal email"
                  />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label>Role</Label>
                    <Select value={roleId} onValueChange={setRoleId}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {roles
                          .filter((r) => actorIsOwner || !r.isOwnerRole)
                          .map((r) => (
                            <SelectItem key={r.id} value={r.id}>
                              {r.name}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label>Password</Label>
                    <Input
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      minLength={6}
                      required
                    />
                  </div>
                </div>
                <DialogFooter>
                  <Button type="submit" disabled={submitting}>
                    {submitting ? 'Creating…' : 'Create member'}
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      <TabsContent value="members">
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Username</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Access</TableHead>
                  <TableHead>Active</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.map((m) => (
                  <TableRow key={m.userId}>
                    <TableCell>
                      <div className="font-medium">{m.fullName}</div>
                      <div className="text-xs text-muted-foreground">
                        {m.hasRealEmail ? m.email : 'POS-only (synthetic email)'}
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">@{m.username}</TableCell>
                    <TableCell>
                      <Badge variant={m.isOwnerRole ? 'default' : 'secondary'}>{m.roleName}</Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex gap-1.5">
                        {m.hasWebAccess && <Badge variant="success">Web</Badge>}
                        {m.hasPosAccess && <Badge variant="outline">POS</Badge>}
                        {!m.hasWebAccess && !m.hasPosAccess && (
                          <Badge variant="destructive">None</Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Switch
                        checked={m.isActive}
                        disabled={m.isOwnerRole && !actorIsOwner}
                        onCheckedChange={() => void toggleActive(m)}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </TabsContent>

      <TabsContent value="roles">
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {roles.map((r) => (
            <Card key={r.id}>
              <CardHeader>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">{r.name}</CardTitle>
                    <CardDescription>{r.description || 'Custom role'}</CardDescription>
                  </div>
                  <Badge variant="secondary">{r.memberCount} user(s)</Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <div className="flex flex-wrap gap-1.5">
                  {(r.isOwnerRole || r.permissions.includes('web.access')) && (
                    <Badge variant="success">Web Access</Badge>
                  )}
                  {(r.isOwnerRole || r.permissions.includes('pos.access')) && (
                    <Badge variant="outline">POS Access</Badge>
                  )}
                </div>
                <div className="flex justify-between text-muted-foreground">
                  <span>Max Discount</span>
                  <span className="font-medium text-foreground">
                    {r.isOwnerRole ? '100%' : `${r.maxDiscountBps / 100}%`}
                  </span>
                </div>
                <div className="flex justify-between text-muted-foreground">
                  <span>Max Void</span>
                  <span className="font-medium text-foreground">
                    {r.isOwnerRole ? 'Unlimited' : formatINR(r.maxVoidMinor)}
                  </span>
                </div>
                {!r.isOwnerRole && (
                  <Button variant="outline" size="sm" className="w-full" onClick={() => openEditRole(r)}>
                    Edit permissions
                  </Button>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      </TabsContent>

      <Dialog open={roleOpen} onOpenChange={setRoleOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editingRole ? `Edit ${editingRole.name}` : 'Create Role'}</DialogTitle>
            <DialogDescription>
              Toggle Web Dashboard Access, POS Terminal Access, module rights, and financial caps. Changes sync to POS automatically.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveRole} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>Role name</Label>
                <Input value={rName} onChange={(e) => setRName(e.target.value)} required />
              </div>
              <div className="space-y-2">
                <Label>Description</Label>
                <Input value={rDesc} onChange={(e) => setRDesc(e.target.value)} />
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
                  value={rDiscPct}
                  onChange={(e) => setRDiscPct(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label>Max void amount (₹)</Label>
                <Input
                  type="number"
                  step="1"
                  min="0"
                  value={rVoidRs}
                  onChange={(e) => setRVoidRs(e.target.value)}
                />
              </div>
            </div>

            <div className="max-h-80 space-y-4 overflow-y-auto rounded-lg border p-3">
              {GROUPS.map((group) => (
                <div key={group} className="space-y-2">
                  <div className="text-xs font-semibold text-muted-foreground uppercase">{group}</div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {PERMISSION_REGISTRY.filter((p) => p.category === group).map((perm) => (
                      <label
                        key={perm.code}
                        className="flex cursor-pointer items-start gap-2.5 rounded-md border p-2 text-xs hover:bg-accent/50"
                      >
                        <Checkbox
                          checked={rPerms.has(perm.code)}
                          onCheckedChange={() => togglePerm(perm.code)}
                          className="mt-0.5"
                        />
                        <div className="space-y-0.5">
                          <div className="font-medium leading-none">{perm.label}</div>
                          <div className="text-[11px] text-muted-foreground">{perm.description}</div>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            <DialogFooter>
              <Button type="submit" disabled={submitting}>
                {submitting ? 'Saving…' : 'Save & sync role'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Tabs>
  );
}
