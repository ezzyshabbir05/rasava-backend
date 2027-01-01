import { and, asc, eq } from 'drizzle-orm';
import {
  addonGroups,
  addonOptions,
  menuCategories,
  menuItemVariations,
  menuItems,
  menuSchedules,
  outletSettings,
} from '@/db/schema';
import type { AvailabilityWindow } from '@/lib/menu-validation';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { AvailabilityBoardClient } from './availability-client';

export const metadata = { title: 'Availability & Scheduling' };

export default async function MenuAvailabilityPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.menu.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const schedules = await tx
      .select({
        id: menuSchedules.id,
        name: menuSchedules.name,
        windows: menuSchedules.windows,
      })
      .from(menuSchedules)
      .where(and(eq(menuSchedules.outletId, outlet.outletId), eq(menuSchedules.isActive, true)))
      .orderBy(asc(menuSchedules.name));

    const categories = await tx
      .select({
        id: menuCategories.id,
        name: menuCategories.name,
        scheduleId: menuCategories.scheduleId,
      })
      .from(menuCategories)
      .where(and(eq(menuCategories.outletId, outlet.outletId), eq(menuCategories.isActive, true)))
      .orderBy(asc(menuCategories.displayOrder), asc(menuCategories.name));

    const items = await tx
      .select({
        id: menuItems.id,
        name: menuItems.name,
        categoryId: menuItems.categoryId,
        groupName: menuCategories.name,
        categoryScheduleId: menuCategories.scheduleId,
        scheduleId: menuItems.scheduleId,
        isAvailable: menuItems.isAvailable,
        autoTurnOnAt: menuItems.autoTurnOnAt,
      })
      .from(menuItems)
      .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
      .where(and(eq(menuItems.outletId, outlet.outletId), eq(menuItems.isActive, true)))
      .orderBy(asc(menuItems.isAvailable), asc(menuCategories.displayOrder), asc(menuItems.name));

    const variations = await tx
      .select({
        id: menuItemVariations.id,
        name: menuItemVariations.name,
        groupName: menuItems.name,
        scheduleId: menuItemVariations.scheduleId,
        isAvailable: menuItemVariations.isAvailable,
        autoTurnOnAt: menuItemVariations.autoTurnOnAt,
      })
      .from(menuItemVariations)
      .innerJoin(menuItems, eq(menuItems.id, menuItemVariations.menuItemId))
      .where(
        and(
          eq(menuItemVariations.outletId, outlet.outletId),
          eq(menuItemVariations.isActive, true),
          eq(menuItems.isActive, true),
        ),
      )
      .orderBy(asc(menuItemVariations.isAvailable), asc(menuItems.name), asc(menuItemVariations.name));

    const addons = await tx
      .select({
        id: addonOptions.id,
        name: addonOptions.name,
        groupName: addonGroups.name,
        isAvailable: addonOptions.isAvailable,
        autoTurnOnAt: addonOptions.autoTurnOnAt,
      })
      .from(addonOptions)
      .innerJoin(addonGroups, eq(addonGroups.id, addonOptions.addonGroupId))
      .where(
        and(
          eq(addonOptions.outletId, outlet.outletId),
          eq(addonOptions.isActive, true),
          eq(addonGroups.isActive, true),
        ),
      )
      .orderBy(asc(addonOptions.isAvailable), asc(addonGroups.name), asc(addonOptions.name));

    const [settings] = await tx
      .select({ sessionTtlHours: outletSettings.sessionTtlHours })
      .from(outletSettings)
      .where(eq(outletSettings.outletId, outlet.outletId))
      .limit(1);
    void settings;

    return {
      schedules: schedules.map((s) => ({
        id: s.id,
        name: s.name,
        windows: (Array.isArray(s.windows) ? s.windows : []) as AvailabilityWindow[],
      })),
      categories,
      items: items.map((r) => ({
        ...r,
        autoTurnOnAt: r.autoTurnOnAt ? r.autoTurnOnAt.toISOString() : null,
      })),
      variations: variations.map((r) => ({
        ...r,
        autoTurnOnAt: r.autoTurnOnAt ? r.autoTurnOnAt.toISOString() : null,
      })),
      addons: addons.map((r) => ({
        ...r,
        autoTurnOnAt: r.autoTurnOnAt ? r.autoTurnOnAt.toISOString() : null,
      })),
    };
  });

  return (
    <AvailabilityBoardClient
      outletId={outlet.outletId}
      schedules={data.schedules}
      categories={data.categories}
      items={data.items}
      variations={data.variations}
      addons={data.addons}
    />
  );
}
