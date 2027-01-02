import { asc, eq, sql } from 'drizzle-orm';
import { diningTables, floorSections } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { SectionsClient } from './sections-client';

export const metadata = { title: 'Sections' };

export default async function SectionsPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.floorplan.manage',
  );

  const sections = await withTenantTx(ctx.tenantId, async (tx) => {
    const rows = await tx
      .select({
        id: floorSections.id,
        name: floorSections.name,
        displayOrder: floorSections.displayOrder,
        isActive: floorSections.isActive,
      })
      .from(floorSections)
      .where(eq(floorSections.outletId, outlet.outletId))
      .orderBy(asc(floorSections.displayOrder), asc(sql`lower(${floorSections.name})`));

    const tableRows = await tx
      .select({
        sectionId: diningTables.sectionId,
        seatCapacity: diningTables.seatCapacity,
        isActive: diningTables.isActive,
      })
      .from(diningTables)
      .where(eq(diningTables.outletId, outlet.outletId));

    const stats = new Map<string, { tableCount: number; seatCount: number }>();
    for (const t of tableRows) {
      if (!t.sectionId) continue;
      const cur = stats.get(t.sectionId) ?? { tableCount: 0, seatCount: 0 };
      cur.tableCount += 1;
      if (t.isActive) cur.seatCount += t.seatCapacity ?? 0;
      stats.set(t.sectionId, cur);
    }

    return rows.map((s) => ({
      ...s,
      tableCount: stats.get(s.id)?.tableCount ?? 0,
      seatCount: stats.get(s.id)?.seatCount ?? 0,
    }));
  });

  return <SectionsClient key={outlet.outletId} outletId={outlet.outletId} sections={sections} />;
}
