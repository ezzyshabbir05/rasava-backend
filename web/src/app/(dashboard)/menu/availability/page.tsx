import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { PageHeader } from '@/components/shell/page-header';
import { AvailabilityBoardClient } from './availability-client';

export const metadata = { title: 'Availability' };

export default async function MenuAvailabilityPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.menu.manage');

  const items = await withTenantTx(ctx.tenantId, async (client) => {
    const res = await client.query<{ id: string; name: string; category_name: string; is_available: boolean }>(
      `SELECT mi.id, mi.name, mc.name AS category_name, mi.is_available
       FROM menu_items mi JOIN menu_categories mc ON mc.id = mi.category_id
       WHERE mi.outlet_id = $1 AND mi.is_active = TRUE
       ORDER BY mi.is_available ASC, mc.display_order ASC, mi.name ASC`,
      [outlet.outletId],
    );
    return res.rows.map((r) => ({ id: r.id, name: r.name, categoryName: r.category_name, isAvailable: r.is_available }));
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Availability Board" description="Quickly toggle dishes in/out of stock — pushes instantly to POS." />
      <AvailabilityBoardClient outletId={outlet.outletId} items={items} />
    </div>
  );
}
