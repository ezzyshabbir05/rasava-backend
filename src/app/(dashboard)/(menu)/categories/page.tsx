import { and, asc, eq } from 'drizzle-orm';
import { menuCategories, menuSchedules } from '@/db/schema';
import type { AvailabilityWindow } from '@/lib/menu-validation';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { CategoriesClient } from './categories-client';

export const metadata = { title: 'Categories' };

export default async function MenuCategoriesPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.menu.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const categories = await tx
      .select({
        id: menuCategories.id,
        name: menuCategories.name,
        displayOrder: menuCategories.displayOrder,
        scheduleId: menuCategories.scheduleId,
      })
      .from(menuCategories)
      .where(and(eq(menuCategories.outletId, outlet.outletId), eq(menuCategories.isActive, true)))
      .orderBy(asc(menuCategories.displayOrder), asc(menuCategories.name));

    const schedules = await tx
      .select({
        id: menuSchedules.id,
        name: menuSchedules.name,
        windows: menuSchedules.windows,
      })
      .from(menuSchedules)
      .where(and(eq(menuSchedules.outletId, outlet.outletId), eq(menuSchedules.isActive, true)))
      .orderBy(asc(menuSchedules.name));

    return {
      categories,
      schedules: schedules.map((s) => ({
        id: s.id,
        name: s.name,
        windows: (Array.isArray(s.windows) ? s.windows : []) as AvailabilityWindow[],
      })),
    };
  });

  return (
    <CategoriesClient
      outletId={outlet.outletId}
      categories={data.categories}
      schedules={data.schedules}
    />
  );
}
