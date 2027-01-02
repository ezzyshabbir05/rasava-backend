import { and, asc, eq } from 'drizzle-orm';
import {
  addonGroups,
  inventoryItems,
  kitchenStations,
  menuCategories,
  menuSchedules,
  variationTemplates,
} from '@/db/schema';
import type { AvailabilityWindow } from '@/lib/menu-validation';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { DishForm } from '../dish-form';

export const metadata = { title: 'Add Dish' };

export default async function NewDishPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.menu.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const categories = await tx
      .select({ id: menuCategories.id, name: menuCategories.name })
      .from(menuCategories)
      .where(and(eq(menuCategories.outletId, outlet.outletId), eq(menuCategories.isActive, true)))
      .orderBy(asc(menuCategories.displayOrder), asc(menuCategories.name));

    const stations = await tx
      .select({ id: kitchenStations.id, code: kitchenStations.code, name: kitchenStations.name })
      .from(kitchenStations)
      .where(and(eq(kitchenStations.outletId, outlet.outletId), eq(kitchenStations.isActive, true)))
      .orderBy(asc(kitchenStations.displayOrder), asc(kitchenStations.name));

    const groups = await tx
      .select({
        id: addonGroups.id,
        name: addonGroups.name,
        isRequired: addonGroups.isRequired,
        minChoices: addonGroups.minChoices,
        maxChoices: addonGroups.maxChoices,
        allowRepeat: addonGroups.allowRepeat,
      })
      .from(addonGroups)
      .where(and(eq(addonGroups.outletId, outlet.outletId), eq(addonGroups.isActive, true)))
      .orderBy(asc(addonGroups.displayOrder), asc(addonGroups.name));

    const schedules = await tx
      .select({
        id: menuSchedules.id,
        name: menuSchedules.name,
        windows: menuSchedules.windows,
      })
      .from(menuSchedules)
      .where(and(eq(menuSchedules.outletId, outlet.outletId), eq(menuSchedules.isActive, true)))
      .orderBy(asc(menuSchedules.name));

    const templates = await tx
      .select({
        id: variationTemplates.id,
        department: variationTemplates.department,
        name: variationTemplates.name,
      })
      .from(variationTemplates)
      .where(and(eq(variationTemplates.outletId, outlet.outletId), eq(variationTemplates.isActive, true)))
      .orderBy(asc(variationTemplates.department), asc(variationTemplates.displayOrder), asc(variationTemplates.name));

    const invItems = await tx
      .select({
        id: inventoryItems.id,
        name: inventoryItems.name,
        baseUnitCode: inventoryItems.baseUnitCode,
      })
      .from(inventoryItems)
      .where(and(eq(inventoryItems.outletId, outlet.outletId), eq(inventoryItems.isActive, true)))
      .orderBy(asc(inventoryItems.name))
      .limit(300);

    return {
      categories,
      stations,
      groups,
      schedules: schedules.map((s) => ({
        id: s.id,
        name: s.name,
        windows: (Array.isArray(s.windows) ? s.windows : []) as AvailabilityWindow[],
      })),
      templates,
      inventoryItems: invItems,
    };
  });

  return (
    <DishForm
      outletId={outlet.outletId}
      categories={data.categories}
      stations={data.stations}
      addonGroups={data.groups}
      schedules={data.schedules}
      variationTemplates={data.templates}
      inventoryItems={data.inventoryItems}
    />
  );
}
