import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { IntegrationsClient } from './integrations-client';

export const metadata = { title: 'Integrations' };

export default async function IntegrationsPage() {
  const base = await requireWebAccess();
  await requireOutletPermission(base.activeOutlet.outletId, 'web.settings.manage');

  return <IntegrationsClient />;
}
