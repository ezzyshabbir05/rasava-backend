import type { PoolClient } from 'pg';

export async function loadOutletDiscountsTx(
  client: PoolClient,
  tenantId: string,
  outletId: string,
) {
  const res = await client.query<{
    id: string;
    outlet_id: string;
    name: string;
    discount_type: string;
    value: string;
    max_discount_minor: string | null;
    min_order_minor: string;
    order_types: string[];
    schedule: unknown;
    requires_manager_approval: boolean;
    is_active: boolean;
    version: string;
    updated_at: Date;
  }>(
    `SELECT id, outlet_id, name, discount_type,
            value::text AS value,
            max_discount_minor::text AS max_discount_minor,
            min_order_minor::text AS min_order_minor,
            order_types, schedule, requires_manager_approval,
            is_active, version::text AS version, updated_at
     FROM discounts
     WHERE tenant_id = $1 AND outlet_id = $2
     ORDER BY is_active DESC, name ASC`,
    [tenantId, outletId],
  );
  return res.rows.map((r) => ({
    ...r,
    value: Number(r.value),
    max_discount_minor: r.max_discount_minor !== null ? Number(r.max_discount_minor) : null,
    min_order_minor: Number(r.min_order_minor),
    version: Number(r.version),
    updated_at: new Date(r.updated_at).toISOString(),
  }));
}
