import { requireWebAccess, canSee } from '@/lib/authz';
import { AppShell } from '@/components/shell/app-shell';
import { NAV_HOME, NAV_SECTIONS } from '@/components/shell/nav-config';

export const dynamic = 'force-dynamic';

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireWebAccess();

  const showHome = !NAV_HOME.permission || canSee(ctx.activeOutlet, NAV_HOME.permission);
  const visibleSections = NAV_SECTIONS.map((sec) => ({
    ...sec,
    children: sec.children.filter(
      (child) => !child.permission || canSee(ctx.activeOutlet, child.permission),
    ),
  })).filter((sec) => sec.children.length > 0);

  return (
    <AppShell
      tenantName={ctx.tenantName}
      userName={ctx.fullName}
      userHandle={ctx.username}
      activeOutlet={ctx.activeOutlet}
      assignments={ctx.assignments}
      canSwitchOutlets={ctx.canAccessMultipleOutlets && ctx.assignments.length > 1}
      showHome={showHome}
      sections={visibleSections}
    >
      {children}
    </AppShell>
  );
}
