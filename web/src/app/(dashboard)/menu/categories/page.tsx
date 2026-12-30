import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { PageHeader } from '@/components/shell/page-header';
import { CategoriesClient } from './categories-client';

export const metadata = { title: 'Categories' };

export default async function MenuCategoriesPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.menu.manage');

  const categories = await withTenantTx(ctx.tenantId, async (client) => {
    const res = await client.query<{ id: string; name: string; item_count: string }>(
      `SELECT mc.id, mc.name, COUNT(mi.id) FILTER (WHERE mi.is_active = TRUE)::text AS item_count
       FROM menu_categories mc
       LEFT JOIN menu_items mi ON mi.category_id = mc.id
       WHERE mc.outlet_id = $1 AND mc.is_active = TRUE
       GROUP BY mc.id
       ORDER BY mc.display_order ASC, mc.name ASC`,
      [outlet.outletId],
    );
    return res.rows.map((r) => ({ id: r.id, name: r.name, itemCount: Number(r.item_count) }));
  });

  return (
    <div className="space-y-6">
      <PageHeader title="Categories" description="Organize dishes into clean sections for POS and reports." />
      <CategoriesClient outletId={outlet.outletId} categories={categories} />
    </div>
  );
}
