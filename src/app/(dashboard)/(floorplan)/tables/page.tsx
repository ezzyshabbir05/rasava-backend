import { asc, eq, sql } from 'drizzle-orm';
import { diningTables, floorSections } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { TablesClient } from './tables-client';

export const metadata = { title: 'Tables' };

export default async function TablesPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.floorplan.manage',
  );

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const sections = await tx
      .select({
        id: floorSections.id,
        name: floorSections.name,
        displayOrder: floorSections.displayOrder,
        isActive: floorSections.isActive,
      })
      .from(floorSections)
      .where(eq(floorSections.outletId, outlet.outletId))
      .orderBy(asc(floorSections.displayOrder), asc(sql`lower(${floorSections.name})`));

    const tables = await tx
      .select({
        id: diningTables.id,
        sectionId: diningTables.sectionId,
        tableCode: diningTables.tableCode,
        seatCapacity: diningTables.seatCapacity,
        displayOrder: diningTables.displayOrder,
        isActive: diningTables.isActive,
      })
      .from(diningTables)
      .where(eq(diningTables.outletId, outlet.outletId))
      .orderBy(asc(diningTables.displayOrder), asc(diningTables.tableCode));

    return { sections, tables };
  });

  return (
    <TablesClient
      key={outlet.outletId}
      outletId={outlet.outletId}
      sections={data.sections}
      tables={data.tables}
    />
  );
}
