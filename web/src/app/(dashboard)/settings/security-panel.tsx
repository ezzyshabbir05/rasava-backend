'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { changePasswordAction, revokeSessionAction } from '@/app/actions/auth-actions';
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

export function SecurityPanel({ sessions }: { sessions: ActiveSessionRow[] }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [saving, setSaving] = useState(false);

  async function onChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    const res = await changePasswordAction({ currentPassword, newPassword });
    setSaving(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success(res.message ?? 'Password updated.');
    setCurrentPassword('');
    setNewPassword('');
  }

  async function onRevoke(sessionId: string) {
    const res = await revokeSessionAction(sessionId);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success('Session revoked.');
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Change Password</CardTitle>
          <CardDescription>
            Updates your single Argon2id password for both the web dashboard and offline POS terminals.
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
              {saving ? 'Updating…' : 'Update password'}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Active Web Sessions</CardTitle>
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
                <Button variant="outline" size="xs" onClick={() => onRevoke(s.id)}>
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
