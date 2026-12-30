'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { revokeStationAction } from '@/app/actions/station-actions';
import { Button } from '@/components/ui/button';

export function RevokeStationButton({ outletId }: { outletId: string }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  async function onRevoke() {
    if (!confirm('Revoke this Master Billing Station? It will stop syncing immediately.')) return;
    setLoading(true);
    const res = await revokeStationAction(outletId);
    setLoading(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    toast.success(res.message ?? 'Station revoked.');
    router.refresh();
  }

  return (
    <Button variant="destructive" size="sm" disabled={loading} onClick={() => void onRevoke()}>
      {loading ? 'Revoking…' : 'Revoke terminal'}
    </Button>
  );
}
