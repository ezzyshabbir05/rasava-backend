'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  changePasswordAction,
  revokeSessionAction,
  setOwnPosPinAction,
} from '@/app/actions/auth-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { formatISTDateTime } from '@/lib/format';

export interface ActiveSessionRow {
  id: string;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

export function SecurityPanel({
  canUsePos = false,
  hasPosPin = false,
  sessions,
}: {
  canUsePos?: boolean;
  hasPosPin?: boolean;
  sessions: ActiveSessionRow[];
}) {
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [saving, setSaving] = useState(false);

  const [posPin, setPosPin] = useState('');
  const [confirmPosPin, setConfirmPosPin] = useState('');
  const [savingPin, setSavingPin] = useState(false);

  async function onChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    const res = await changePasswordAction({ currentPassword, newPassword });
    setSaving(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success(res.message ?? 'Web password updated.');
    setCurrentPassword('');
    setNewPassword('');
  }

  async function onSavePosPin(e: React.FormEvent) {
    e.preventDefault();
    if (!/^\d{6}$/.test(posPin)) {
      toast.error('POS PIN must be strictly 6 numeric digits.');
      return;
    }
    if (posPin !== confirmPosPin) {
      toast.error('POS PIN confirmation does not match.');
      return;
    }
    setSavingPin(true);
    const res = await setOwnPosPinAction({ pin: posPin });
    setSavingPin(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success(res.message ?? 'POS PIN updated.');
    setPosPin('');
    setConfirmPosPin('');
    router.refresh();
  }

  async function onRevoke(sessionId: string) {
    const res = await revokeSessionAction(sessionId);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success('Session revoked.');
    router.refresh();
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Change Web Password</CardTitle>
          <CardDescription>
            Updates your web dashboard password only. This password is never sent to POS terminals.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={onChangePassword} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="cur-pw">Current password</Label>
              <Input
                id="cur-pw"
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-pw">New password (min 8 characters)</Label>
              <Input
                id="new-pw"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                minLength={8}
                required
              />
            </div>
            <Button type="submit" disabled={saving}>
              {saving ? 'Updating…' : 'Update web password'}
            </Button>
          </form>
        </CardContent>
      </Card>

      {canUsePos && (
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle>POS Terminal PIN</CardTitle>
              <Badge variant={hasPosPin ? 'success' : 'secondary'}>
                {hasPosPin ? '6-digit PIN set' : 'Not set'}
              </Badge>
            </div>
            <CardDescription>
              Used with your username to sign in on Rasava Orbit POS terminals. Separate from your web password.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={onSavePosPin} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="pos-pin">New 6-digit POS PIN</Label>
                <Input
                  id="pos-pin"
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  value={posPin}
                  onChange={(e) => setPosPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="Enter 6 digits"
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="pos-pin-confirm">Confirm 6-digit POS PIN</Label>
                <Input
                  id="pos-pin-confirm"
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  value={confirmPosPin}
                  onChange={(e) => setConfirmPosPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="Re-enter 6 digits"
                  required
                />
              </div>
              <Button type="submit" disabled={savingPin || posPin.length !== 6}>
                {savingPin ? 'Saving…' : hasPosPin ? 'Update POS PIN' : 'Set POS PIN'}
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Active Web Sessions</CardTitle>
          <CardDescription>Revoke any browser session you do not recognize.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {sessions.map((s) => (
            <div
              key={s.id}
              className="flex items-start justify-between gap-3 rounded-lg border p-3 text-sm"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2 font-medium">
                  <span className="truncate">{s.userAgent || 'Browser session'}</span>
                  {s.isCurrent && <Badge variant="success">Current</Badge>}
                </div>
                <div className="text-xs text-muted-foreground">
                  IP: {s.ipAddress ?? '—'} · Signed in {formatISTDateTime(s.createdAt)}
                </div>
              </div>
              {!s.isCurrent && (
                <Button variant="destructive" size="xs" onClick={() => onRevoke(s.id)}>
                  Sign out
                </Button>
              )}
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
