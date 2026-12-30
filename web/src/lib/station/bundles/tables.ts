import type { PoolClient } from 'pg';

export async function loadTablesBundle(client: PoolClient, outletId: string) {
  const secRes = await client.query<{
    id: string;
    outlet_id: string;
    name: string;
    display_order: number;
    is_active: boolean;
    version: string;
  }>(
    `SELECT id, outlet_id, name, display_order, is_active, version::text AS version
     FROM floor_sections
     WHERE outlet_id = $1
     ORDER BY display_order ASC, lower(name) ASC`,
    [outletId],
  );
  const tblRes = await client.query<{
    id: string;
    outlet_id: string;
    section_id: string | null;
    table_code: string;
    seat_capacity: number | null;
    display_order: number;
    is_active: boolean;
    version: string;
  }>(
    `SELECT id, outlet_id, section_id, table_code, seat_capacity, display_order, is_active, version::text AS version
     FROM dining_tables
     WHERE outlet_id = $1
     ORDER BY display_order ASC, table_code ASC`,
    [outletId],
  );

  return {
    sections: secRes.rows.map((r) => ({ ...r, version: Number(r.version) })),
    tables: tblRes.rows.map((r) => ({ ...r, version: Number(r.version) })),
  };
}
