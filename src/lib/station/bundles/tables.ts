import { asc, eq, sql } from 'drizzle-orm';
import type { DbOrTx } from '@/db';
import { diningTables, floorSections } from '@/db/schema';

export async function loadTablesBundle(tx: DbOrTx, outletId: string) {
  const sections = await tx
    .select({
      id: floorSections.id,
      outlet_id: floorSections.outletId,
      name: floorSections.name,
      display_order: floorSections.displayOrder,
      is_active: floorSections.isActive,
      version: floorSections.version,
    })
    .from(floorSections)
    .where(eq(floorSections.outletId, outletId))
    .orderBy(asc(floorSections.displayOrder), asc(sql`lower(${floorSections.name})`));

  const tables = await tx
    .select({
      id: diningTables.id,
      outlet_id: diningTables.outletId,
      section_id: diningTables.sectionId,
      table_code: diningTables.tableCode,
      seat_capacity: diningTables.seatCapacity,
      display_order: diningTables.displayOrder,
      is_active: diningTables.isActive,
      version: diningTables.version,
    })
    .from(diningTables)
    .where(eq(diningTables.outletId, outletId))
    .orderBy(asc(diningTables.displayOrder), asc(diningTables.tableCode));

  return {
    sections: sections.map((r) => ({ ...r, version: Number(r.version) })),
    tables: tables.map((r) => ({ ...r, version: Number(r.version) })),
  };
}
