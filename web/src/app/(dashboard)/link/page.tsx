import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { PageHeader } from '@/components/shell/page-header';
import { LinkStationClient } from './link-client';

export const metadata = { title: 'Link Master Station' };

export default async function LinkPage({
  searchParams,
}: {
  searchParams: Promise<{ code?: string }>;
}) {
  const base = await requireWebAccess();
  const { outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.devices.manage',
  );
  const params = await searchParams;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Link Terminal"
        description="Approve a one-time pairing code shown on your billing PC."
      />
      <LinkStationClient outletId={outlet.outletId} initialCode={params.code ?? ''} />
    </div>
  );
}
