import { and, asc, eq, sql } from 'drizzle-orm';
import { menuCategories, menuItems } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { PageHeader } from '@/components/shell/page-header';
import { CategoriesClient } from './categories-client';

export const metadata = { title: 'Categories' };

export default async function MenuCategoriesPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.menu.manage');

  const categories = await withTenantTx(ctx.tenantId, (tx) =>
    tx
      .select({
        id: menuCategories.id,
        name: menuCategories.name,
        itemCount: sql<number>`COUNT(${menuItems.id}) FILTER (WHERE ${menuItems.isActive} = TRUE)::int`,
      })
      .from(menuCategories)
      .leftJoin(menuItems, eq(menuItems.categoryId, menuCategories.id))
      .where(and(eq(menuCategories.outletId, outlet.outletId), eq(menuCategories.isActive, true)))
      .groupBy(menuCategories.id)
      .orderBy(asc(menuCategories.displayOrder), asc(menuCategories.name)),
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Categories" description="Organize dishes into clean sections for POS and reports." />
      <CategoriesClient outletId={outlet.outletId} categories={categories} />
    </div>
  );
}
