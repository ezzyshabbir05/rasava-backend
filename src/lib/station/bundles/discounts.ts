import { and, asc, desc, eq } from 'drizzle-orm';
import type { DbOrTx } from '@/db';
import { discounts } from '@/db/schema';

export async function loadOutletDiscountsTx(
  tx: DbOrTx,
  tenantId: string,
  outletId: string,
) {
  const rows = await tx
    .select({
      id: discounts.id,
      outlet_id: discounts.outletId,
      name: discounts.name,
      discount_type: discounts.discountType,
      value: discounts.value,
      max_discount_minor: discounts.maxDiscountMinor,
      min_order_minor: discounts.minOrderMinor,
      order_types: discounts.orderTypes,
      schedule: discounts.schedule,
      requires_manager_approval: discounts.requiresManagerApproval,
      is_active: discounts.isActive,
      version: discounts.version,
      updated_at: discounts.updatedAt,
    })
    .from(discounts)
    .where(and(eq(discounts.tenantId, tenantId), eq(discounts.outletId, outletId)))
    .orderBy(desc(discounts.isActive), asc(discounts.name));

  return rows.map((r) => ({
    ...r,
    value: Number(r.value),
    max_discount_minor: r.max_discount_minor !== null ? Number(r.max_discount_minor) : null,
    min_order_minor: Number(r.min_order_minor),
    version: Number(r.version),
    updated_at: new Date(r.updated_at).toISOString(),
  }));
}
