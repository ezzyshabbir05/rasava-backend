import { and, asc, eq } from 'drizzle-orm';
import { menuCategories, menuItems } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { PageHeader } from '@/components/shell/page-header';
import { AvailabilityBoardClient } from './availability-client';

export const metadata = { title: 'Availability' };

export default async function MenuAvailabilityPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.menu.manage');

  const items = await withTenantTx(ctx.tenantId, (tx) =>
    tx
      .select({
        id: menuItems.id,
        name: menuItems.name,
        categoryName: menuCategories.name,
        isAvailable: menuItems.isAvailable,
      })
      .from(menuItems)
      .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
      .where(and(eq(menuItems.outletId, outlet.outletId), eq(menuItems.isActive, true)))
      .orderBy(asc(menuItems.isAvailable), asc(menuCategories.displayOrder), asc(menuItems.name)),
  );

  return (
    <div className="space-y-6">
      <PageHeader title="Availability Board" description="Quickly toggle dishes in/out of stock — pushes instantly to POS." />
      <AvailabilityBoardClient outletId={outlet.outletId} items={items} />
    </div>
  );
}
