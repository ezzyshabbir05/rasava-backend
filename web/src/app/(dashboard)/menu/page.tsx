import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { PageHeader } from '@/components/shell/page-header';
import { MenuClient } from './menu-client';

export const metadata = { title: 'Menu Studio' };

export default async function MenuPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.menu.manage',
  );

  const data = await withTenantTx(ctx.tenantId, async (client) => {
    const catRes = await client.query<{ id: string; name: string }>(
      'SELECT id, name FROM menu_categories WHERE outlet_id = $1 AND is_active = TRUE ORDER BY display_order ASC, name ASC',
      [outlet.outletId],
    );
    const itemRes = await client.query<{
      id: string;
      category_name: string;
      name: string;
      dietary_type: string;
      base_price_minor: string;
      gst_rate_bps: number;
      is_available: boolean;
    }>(
      `SELECT mi.id, mc.name AS category_name, mi.name, mi.dietary_type,
              mi.base_price_minor::text AS base_price_minor, mi.gst_rate_bps, mi.is_available
       FROM menu_items mi
       JOIN menu_categories mc ON mc.id = mi.category_id
       WHERE mi.outlet_id = $1 AND mi.is_active = TRUE
       ORDER BY mc.display_order ASC, mi.display_order ASC, mi.name ASC`,
      [outlet.outletId],
    );
    return {
      categories: catRes.rows,
      items: itemRes.rows.map((i) => ({
        id: i.id,
        categoryName: i.category_name,
        name: i.name,
        dietaryType: i.dietary_type,
        basePriceMinor: Number(i.base_price_minor),
        gstRateBps: i.gst_rate_bps,
        isAvailable: i.is_available,
      })),
    };
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Menu Studio"
        description="Manage categories, dishes, pricing, and live availability synced to POS."
      />
      <MenuClient outletId={outlet.outletId} categories={data.categories} items={data.items} />
    </div>
  );
}
