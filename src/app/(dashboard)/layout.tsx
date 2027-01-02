import { eq } from 'drizzle-orm';
import { outletSettings } from '@/db/schema';
import { withTenantTx } from '@/db/rls';
import { canSee, requireWebAccess } from '@/lib/authz';
import { getModuleVisibility, resolveOperationalConfig } from '@/lib/outlet-capabilities';
import { loadShellContext } from '@/lib/shell-queries';
import { AppShell } from '@/components/shell/app-shell';
import { NAV_HOME, NAV_SECTIONS } from '@/components/shell/nav-config';

export const dynamic = 'force-dynamic';

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireWebAccess();

  const visRow = await withTenantTx(ctx.tenantId, async (tx) => {
    const [row] = await tx
      .select({
        inventoryMode: outletSettings.inventoryMode,
        operationalConfig: outletSettings.operationalConfig,
      })
      .from(outletSettings)
      .where(eq(outletSettings.outletId, ctx.activeOutlet.outletId))
      .limit(1);
    return row ?? null;
  });

  const opConfig = resolveOperationalConfig(ctx.activeOutlet.outletType, visRow?.operationalConfig);
  const visibility = getModuleVisibility(opConfig, visRow?.inventoryMode ?? 'DISABLED');

  const shellContext = await loadShellContext(
    ctx.tenantId,
    ctx.activeOutlet.outletId,
    visibility.inventory,
  );

  const isVisibleByCapability = (sectionId: string, childId: string): boolean => {
    if (childId === 'setup-tables' || childId === 'setup-sections') return visibility.floorplan;
    if (childId === 'ops-kots') return visibility.kots;
    if (sectionId === 'inventory') return visibility.inventory;
    if (sectionId === 'procurement') return visibility.procurement;
    return true;
  };

  const showHome = !NAV_HOME.permission || canSee(ctx.activeOutlet, NAV_HOME.permission);
  const visibleSections = NAV_SECTIONS.map((sec) => ({
    ...sec,
    children: sec.children.filter(
      (child) =>
        (!child.permission || canSee(ctx.activeOutlet, child.permission)) &&
        isVisibleByCapability(sec.id, child.id),
    ),
  })).filter((sec) => sec.children.length > 0);

  return (
    <AppShell
      tenantName={ctx.tenantName}
      planLabel={shellContext.planLabel}
      userName={ctx.fullName}
      userHandle={ctx.username}
      activeOutlet={ctx.activeOutlet}
      assignments={ctx.assignments}
      canSwitchOutlets={ctx.canAccessMultipleOutlets && ctx.assignments.length > 1}
      showHome={showHome}
      sections={visibleSections}
      shellCounts={shellContext.counts}
      visibility={{ kots: visibility.kots, inventory: visibility.inventory }}
    >
      {children}
    </AppShell>
  );
}
