'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  approvePairingCodeAction,
  lookupPairingCodeAction,
  rejectPairingCodeAction,
  type PairingLookupDto,
} from '@/app/actions/station-actions';
import { formatPairingCode } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';

export function LinkStationClient({
  outletId,
  initialCode,
}: {
  outletId: string;
  initialCode: string;
}) {
  const router = useRouter();
  const [code, setCode] = useState(formatPairingCode(initialCode));
  const [lookup, setLookup] = useState<PairingLookupDto | null>(null);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onLookup(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setReplaceExisting(false);
    setLoading(true);
    try {
      const res = await lookupPairingCodeAction(outletId, code);
      if (!res.ok || !res.data) {
        setLookup(null);
        setError(res.ok ? 'Pairing code not found.' : res.error);
        return;
      }
      setLookup(res.data);
    } catch {
      setError('Unable to look up pairing code. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  async function onApprove() {
    setError(null);
    setLoading(true);
    try {
      const res = await approvePairingCodeAction({
        outletId,
        rawCode: code,
        replaceExisting,
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      toast.success(res.message ?? 'Host Terminal linked.');
      router.push('/devices');
      router.refresh();
    } catch {
      setError('Unable to approve pairing code. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  async function onReject() {
    setError(null);
    setLoading(true);
    try {
      const res = await rejectPairingCodeAction(outletId, code);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      toast.success(res.message ?? 'Pairing request declined.');
      setLookup(null);
      setReplaceExisting(false);
      setCode('');
    } catch {
      setError('Unable to reject pairing code. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card className="max-w-lg">
      <CardHeader>
        <CardTitle>Pair Terminal</CardTitle>
        <CardDescription>
          Enter the 6-character code displayed on your desktop terminal.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <form onSubmit={onLookup} className="flex gap-2">
          <div className="flex-1 space-y-1">
            <Label htmlFor="pairing-code" className="sr-only">
              Pairing code
            </Label>
            <Input
              id="pairing-code"
              value={code}
              onChange={(e) => setCode(formatPairingCode(e.target.value))}
              placeholder="ABC-XYZ"
              className="font-mono text-center text-lg tracking-widest uppercase"
              maxLength={7}
              required
            />
          </div>
          <Button type="submit" disabled={loading}>
            Lookup
          </Button>
        </form>

        {lookup && (
          <div className="space-y-3 rounded-lg border p-4 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Hostname</span>
              <span className="font-medium">{lookup.hostname ?? 'Unknown PC'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">OS / Version</span>
              <span>
                {lookup.osInfo ?? '—'} · {lookup.appVersion ?? '—'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">IP Address</span>
              <span className="font-mono text-xs">{lookup.ipAddress ?? '—'}</span>
            </div>

            {lookup.currentStationStatus === 'ACTIVE' && (
              <label className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-2.5 text-xs">
                <Checkbox
                  checked={replaceExisting}
                  onCheckedChange={(v) => setReplaceExisting(Boolean(v))}
                  className="mt-0.5"
                />
                <span>
                  Replace currently active terminal <strong>{lookup.currentStationCode}</strong>.
                  {lookup.activeLanClientsCount > 0 && (
                    <>
                      {' '}
                      <strong>{lookup.activeLanClientsCount}</strong> paired Node Terminal(s) will need to be re-paired with the new Host Terminal.
                    </>
                  )}
                </span>
              </label>
            )}

            <div className="flex gap-2 pt-1">
              <Button className="flex-1" disabled={loading} onClick={() => void onApprove()}>
                Approve link
              </Button>
              <Button variant="destructive" disabled={loading} onClick={() => void onReject()}>
                Reject
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
