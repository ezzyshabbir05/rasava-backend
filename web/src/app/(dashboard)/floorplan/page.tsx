import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { PageHeader } from '@/components/shell/page-header';
import { FloorplanClient } from './floorplan-client';

export const metadata = { title: 'Floorplan' };

export default async function FloorplanPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.floorplan.manage',
  );

  const data = await withTenantTx(ctx.tenantId, async (client) => {
    const secRes = await client.query<{ id: string; name: string; is_active: boolean }>(
      'SELECT id, name, is_active FROM floor_sections WHERE outlet_id = $1 ORDER BY display_order ASC, lower(name) ASC',
      [outlet.outletId],
    );
    const tblRes = await client.query<{
      id: string;
      section_id: string | null;
      table_code: string;
      seat_capacity: number | null;
      is_active: boolean;
    }>(
      'SELECT id, section_id, table_code, seat_capacity, is_active FROM dining_tables WHERE outlet_id = $1 ORDER BY display_order ASC, table_code ASC',
      [outlet.outletId],
    );
    return {
      sections: secRes.rows.map((s) => ({ id: s.id, name: s.name, isActive: s.is_active })),
      tables: tblRes.rows.map((t) => ({
        id: t.id,
        sectionId: t.section_id,
        tableCode: t.table_code,
        seatCapacity: t.seat_capacity,
        isActive: t.is_active,
      })),
    };
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Floorplan"
        description="Manage dining sections and tables. Changes sync immediately to connected POS terminals."
      />
      <FloorplanClient outletId={outlet.outletId} sections={data.sections} tables={data.tables} />
    </div>
  );
}
