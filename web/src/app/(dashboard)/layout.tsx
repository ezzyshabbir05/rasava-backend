import { requireWebAccess, canSee } from '@/lib/authz';
import { AppShell } from '@/components/shell/app-shell';
import { DASHBOARD_NAV } from '@/components/shell/nav-config';

export const dynamic = 'force-dynamic';

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireWebAccess();

  const visibleGroups = DASHBOARD_NAV.map((group) => ({
    ...group,
    items: group.items.filter(
      (item) => !item.permission || canSee(ctx.activeOutlet, item.permission),
    ),
  })).filter((g) => g.items.length > 0);

  return (
    <AppShell
      tenantName={ctx.tenantName}
      userName={ctx.fullName}
      userHandle={ctx.username}
      activeOutlet={ctx.activeOutlet}
      assignments={ctx.assignments}
      navGroups={visibleGroups}
    >
      {children}
    </AppShell>
  );
}
