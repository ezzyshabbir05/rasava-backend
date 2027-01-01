import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { loadMenuHubData } from '@/lib/hub-queries';
import { MenuHubClient } from '@/components/hubs/menu-hub-client';

export const metadata = { title: 'Menu Management' };

export default async function MenuHubPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.menu.manage',
  );

  const data = await loadMenuHubData(ctx.tenantId, outlet.outletId);

  return <MenuHubClient data={data} outletName={outlet.tradeName} />;
}
