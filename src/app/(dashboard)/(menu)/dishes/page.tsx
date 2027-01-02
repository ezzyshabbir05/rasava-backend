import { and, asc, eq } from 'drizzle-orm';
import { kitchenStations, menuCategories, menuItems } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { DishesClient } from './dishes-client';

export const metadata = { title: 'Base Menu' };

export default async function MenuDishesPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.menu.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const categories = await tx
      .select({ id: menuCategories.id, name: menuCategories.name })
      .from(menuCategories)
      .where(and(eq(menuCategories.outletId, outlet.outletId), eq(menuCategories.isActive, true)))
      .orderBy(asc(menuCategories.displayOrder), asc(menuCategories.name));

    const stations = await tx
      .select({ code: kitchenStations.code, name: kitchenStations.name })
      .from(kitchenStations)
      .where(and(eq(kitchenStations.outletId, outlet.outletId), eq(kitchenStations.isActive, true)));

    const stationNameByCode = new Map(stations.map((s) => [s.code, s.name]));

    const items = await tx
      .select({
        id: menuItems.id,
        categoryId: menuItems.categoryId,
        categoryName: menuCategories.name,
        name: menuItems.name,
        shortCode: menuItems.shortCode,
        dietaryType: menuItems.dietaryType,
        basePriceMinor: menuItems.basePriceMinor,
        gstRateBps: menuItems.gstRateBps,
        isTaxInclusive: menuItems.isTaxInclusive,
        kitchenStation: menuItems.kitchenStation,
        isAvailable: menuItems.isAvailable,
      })
      .from(menuItems)
      .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
      .where(and(eq(menuItems.outletId, outlet.outletId), eq(menuItems.isActive, true)))
      .orderBy(asc(menuCategories.displayOrder), asc(menuItems.displayOrder), asc(menuItems.name));

    return {
      categories,
      items: items.map((i) => ({
        ...i,
        basePriceMinor: Number(i.basePriceMinor),
        kitchenStationName: stationNameByCode.get(i.kitchenStation) ?? i.kitchenStation,
      })),
    };
  });

  return (
    <DishesClient
      outletId={outlet.outletId}
      outletCode={outlet.outletCode}
      categories={data.categories}
      items={data.items}
    />
  );
}
