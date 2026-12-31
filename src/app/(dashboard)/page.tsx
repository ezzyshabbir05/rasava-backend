import { requireWebAccess } from '@/lib/authz';
import { DashboardClient } from './dashboard-client';

export const metadata = { title: 'Dashboard' };

export default async function DashboardOverviewPage() {
  await requireWebAccess();
  return <DashboardClient />;
}
