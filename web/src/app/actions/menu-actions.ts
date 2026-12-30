'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { bumpCursorAndNotify, withTenantTx } from '@/db/rls';
import { requireOutletPermission } from '@/lib/authz';
import type { ActionResult } from './auth-actions';

const categorySchema = z.object({
  outletId: z.string().uuid(),
  name: z.string().trim().min(1, 'Category name is required.').max(64),
});

export async function createCategoryAction(
  input: z.infer<typeof categorySchema>,
): Promise<ActionResult> {
  const parsed = categorySchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.menu.manage');

  await withTenantTx(ctx.tenantId, async (client) => {
    await client.query(
      'INSERT INTO menu_categories (tenant_id, outlet_id, name, display_order) VALUES ($1, $2, $3, 1)',
      [ctx.tenantId, parsed.data.outletId, parsed.data.name],
    );
    await bumpCursorAndNotify(client, ctx.tenantId, parsed.data.outletId, 'catalog_version', 'CATALOG_UPDATED');
  });

  revalidatePath('/menu');
  return { ok: true, message: 'Category added.' };
}

const itemSchema = z.object({
  outletId: z.string().uuid(),
  categoryId: z.string().uuid(),
  name: z.string().trim().min(1, 'Dish name is required.').max(120),
  dietaryType: z.enum(['VEG', 'NON_VEG', 'EGG']),
  basePriceMinor: z.number().int().min(0).max(100_000_000),
  gstRateBps: z.number().int().min(0).max(10_000),
});

export async function createMenuItemAction(
  input: z.infer<typeof itemSchema>,
): Promise<ActionResult> {
  const parsed = itemSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.menu.manage');

  await withTenantTx(ctx.tenantId, async (client) => {
    await client.query(
      `INSERT INTO menu_items
         (tenant_id, outlet_id, category_id, name, dietary_type, base_price_minor, gst_rate_bps)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        ctx.tenantId,
        parsed.data.outletId,
        parsed.data.categoryId,
        parsed.data.name,
        parsed.data.dietaryType,
        parsed.data.basePriceMinor,
        parsed.data.gstRateBps,
      ],
    );
    await bumpCursorAndNotify(client, ctx.tenantId, parsed.data.outletId, 'catalog_version', 'CATALOG_UPDATED');
  });

  revalidatePath('/menu');
  return { ok: true, message: 'Dish added & synced to POS.' };
}

export async function toggleItemAvailabilityAction(
  outletId: string,
  itemId: string,
  isAvailable: boolean,
): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(outletId, 'web.menu.manage');
  await withTenantTx(ctx.tenantId, async (client) => {
    await client.query(
      `UPDATE menu_items SET is_available = $3, auto_turn_on_at = NULL, version = version + 1
       WHERE id = $1 AND outlet_id = $2`,
      [itemId, outletId, isAvailable],
    );
    await bumpCursorAndNotify(client, ctx.tenantId, outletId, 'catalog_version', 'CATALOG_UPDATED');
  });
  revalidatePath('/menu');
  return { ok: true };
}
