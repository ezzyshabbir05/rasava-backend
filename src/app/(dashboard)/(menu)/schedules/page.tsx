import { and, asc, eq, isNotNull } from 'drizzle-orm';
import {
  menuCategories,
  menuItemVariations,
  menuItems,
  menuSchedules,
} from '@/db/schema';
import type { AvailabilityWindow } from '@/lib/menu-validation';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { SchedulesClient } from './schedules-client';

export const metadata = { title: 'Schedules' };

export default async function MenuSchedulesPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.menu.manage',
  );

  const schedules = await withTenantTx(ctx.tenantId, async (tx) => {
    const rows = await tx
      .select({
        id: menuSchedules.id,
        name: menuSchedules.name,
        windows: menuSchedules.windows,
      })
      .from(menuSchedules)
      .where(and(eq(menuSchedules.outletId, outlet.outletId), eq(menuSchedules.isActive, true)))
      .orderBy(asc(menuSchedules.name));

    const catLinks = await tx
      .select({ scheduleId: menuCategories.scheduleId })
      .from(menuCategories)
      .where(
        and(
          eq(menuCategories.outletId, outlet.outletId),
          eq(menuCategories.isActive, true),
          isNotNull(menuCategories.scheduleId),
        ),
      );

    const itemLinks = await tx
      .select({ scheduleId: menuItems.scheduleId })
      .from(menuItems)
      .where(
        and(
          eq(menuItems.outletId, outlet.outletId),
          eq(menuItems.isActive, true),
          isNotNull(menuItems.scheduleId),
        ),
      );

    const varLinks = await tx
      .select({ scheduleId: menuItemVariations.scheduleId })
      .from(menuItemVariations)
      .where(
        and(
          eq(menuItemVariations.outletId, outlet.outletId),
          eq(menuItemVariations.isActive, true),
          isNotNull(menuItemVariations.scheduleId),
        ),
      );

    const countBySchedule = (list: { scheduleId: string | null }[]) => {
      const map = new Map<string, number>();
      for (const row of list) {
        if (!row.scheduleId) continue;
        map.set(row.scheduleId, (map.get(row.scheduleId) ?? 0) + 1);
      }
      return map;
    };

    const catCounts = countBySchedule(catLinks);
    const itemCounts = countBySchedule(itemLinks);
    const varCounts = countBySchedule(varLinks);

    return rows.map((s) => ({
      id: s.id,
      name: s.name,
      windows: (Array.isArray(s.windows) ? s.windows : []) as AvailabilityWindow[],
      categoryCount: catCounts.get(s.id) ?? 0,
      dishCount: itemCounts.get(s.id) ?? 0,
      variationCount: varCounts.get(s.id) ?? 0,
    }));
  });

  return <SchedulesClient outletId={outlet.outletId} schedules={schedules} />;
}
