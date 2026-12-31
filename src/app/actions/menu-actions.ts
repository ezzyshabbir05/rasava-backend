'use server';

import { revalidatePath } from 'next/cache';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { menuCategories, menuItems } from '@/db/schema';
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

  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx.insert(menuCategories).values({
      tenantId: ctx.tenantId,
      outletId: parsed.data.outletId,
      name: parsed.data.name,
      displayOrder: 1,
    });
    await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'catalog_version', 'CATALOG_UPDATED');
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

  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx.insert(menuItems).values({
      tenantId: ctx.tenantId,
      outletId: parsed.data.outletId,
      categoryId: parsed.data.categoryId,
      name: parsed.data.name,
      dietaryType: parsed.data.dietaryType,
      basePriceMinor: parsed.data.basePriceMinor,
      gstRateBps: parsed.data.gstRateBps,
    });
    await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'catalog_version', 'CATALOG_UPDATED');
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
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(menuItems)
      .set({
        isAvailable,
        autoTurnOnAt: null,
        version: sql`${menuItems.version} + 1`,
      })
      .where(and(eq(menuItems.id, itemId), eq(menuItems.outletId, outletId)));
    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'catalog_version', 'CATALOG_UPDATED');
  });
  revalidatePath('/menu');
  return { ok: true };
}
