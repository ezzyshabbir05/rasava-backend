import { and, asc, eq } from 'drizzle-orm';
import { menuCategories, menuItems } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { PageHeader } from '@/components/shell/page-header';
import { MenuClient } from '../menu-client';

export const metadata = { title: 'Dishes' };

export default async function MenuDishesPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.menu.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const categories = await tx
      .select({ id: menuCategories.id, name: menuCategories.name })
      .from(menuCategories)
      .where(and(eq(menuCategories.outletId, outlet.outletId), eq(menuCategories.isActive, true)))
      .orderBy(asc(menuCategories.displayOrder), asc(menuCategories.name));

    const items = await tx
      .select({
        id: menuItems.id,
        categoryName: menuCategories.name,
        name: menuItems.name,
        dietaryType: menuItems.dietaryType,
        basePriceMinor: menuItems.basePriceMinor,
        gstRateBps: menuItems.gstRateBps,
        isAvailable: menuItems.isAvailable,
      })
      .from(menuItems)
      .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
      .where(and(eq(menuItems.outletId, outlet.outletId), eq(menuItems.isActive, true)))
      .orderBy(asc(menuCategories.displayOrder), asc(menuItems.displayOrder), asc(menuItems.name));

    return {
      categories,
      items: items.map((i) => ({ ...i, basePriceMinor: Number(i.basePriceMinor) })),
    };
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Dishes" description="Create menu items, set GST rates, and sync live pricing to POS." />
      <MenuClient outletId={outlet.outletId} categories={data.categories} items={data.items} />
    </div>
  );
}
