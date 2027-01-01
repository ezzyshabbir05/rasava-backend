'use server';

import { revalidatePath } from 'next/cache';
import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  addonGroups,
  addonOptions,
  inventoryItems,
  menuCategories,
  menuItemAddonGroups,
  menuItemPriceOverrides,
  menuItemVariations,
  menuItems,
  menuSchedules,
  variationTemplates,
} from '@/db/schema';
import type { DbTx } from '@/db';
import { bumpCursorAndNotify, withTenantTx } from '@/db/rls';
import { requireOutletPermission } from '@/lib/authz';
import {
  getPgUniqueViolationMessage,
  scheduleWindowsSchema,
  validateCardinality,
} from '@/lib/menu-validation';
import type { ActionResult } from './auth-actions';

function revalidateMenu() {
  revalidatePath('/menu');
  revalidatePath('/menu/dishes');
  revalidatePath('/menu/categories');
  revalidatePath('/menu/addons');
  revalidatePath('/menu/availability');
  revalidatePath('/menu/notes');
  revalidatePath('/menu/channels');
}

function parseAutoTurnOnAt(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

// ---------------------------------------------------------------------------
// Reusable Menu Schedules / Dayparts
// ---------------------------------------------------------------------------

const scheduleSchema = z.object({
  outletId: z.string().uuid(),
  name: z.string().trim().min(1, 'Schedule name is required.').max(64),
  windows: scheduleWindowsSchema,
});

export async function createMenuScheduleAction(
  input: z.infer<typeof scheduleSchema>,
): Promise<ActionResult & { id?: string }> {
  const parsed = scheduleSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid schedule.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.menu.manage');

  try {
    const result = await withTenantTx(ctx.tenantId, async (tx) => {
      const [inserted] = await tx
        .insert(menuSchedules)
        .values({
          tenantId: ctx.tenantId,
          outletId: parsed.data.outletId,
          name: parsed.data.name,
          windows: parsed.data.windows,
        })
        .returning({ id: menuSchedules.id });
      await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'catalog_version', 'CATALOG_UPDATED');
      return { ok: true as const, message: 'Schedule created.', id: inserted?.id };
    });
    revalidateMenu();
    return result;
  } catch (err) {
    const dupMsg = getPgUniqueViolationMessage(err);
    if (dupMsg) return { ok: false, error: dupMsg };
    throw err;
  }
}

const updateScheduleSchema = scheduleSchema.extend({
  scheduleId: z.string().uuid(),
});

export async function updateMenuScheduleAction(
  input: z.infer<typeof updateScheduleSchema>,
): Promise<ActionResult> {
  const parsed = updateScheduleSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid schedule.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.menu.manage');

  try {
    const result = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
      const updated = await tx
        .update(menuSchedules)
        .set({
          name: parsed.data.name,
          windows: parsed.data.windows,
          updatedAt: new Date(),
          version: sql`${menuSchedules.version} + 1`,
        })
        .where(
          and(
            eq(menuSchedules.id, parsed.data.scheduleId),
            eq(menuSchedules.outletId, parsed.data.outletId),
            eq(menuSchedules.isActive, true),
          ),
        )
        .returning({ id: menuSchedules.id });
      if (updated.length === 0) return { ok: false, error: 'Schedule not found.' };
      await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'catalog_version', 'CATALOG_UPDATED');
      return { ok: true, message: 'Schedule updated across all linked items.' };
    });
    if (result.ok) revalidateMenu();
    return result;
  } catch (err) {
    const dupMsg = getPgUniqueViolationMessage(err);
    if (dupMsg) return { ok: false, error: dupMsg };
    throw err;
  }
}

export async function deleteMenuScheduleAction(
  outletId: string,
  scheduleId: string,
): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(outletId, 'web.menu.manage');
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(menuCategories)
      .set({ scheduleId: null, updatedAt: new Date(), version: sql`${menuCategories.version} + 1` })
      .where(and(eq(menuCategories.outletId, outletId), eq(menuCategories.scheduleId, scheduleId)));
    await tx
      .update(menuItems)
      .set({ scheduleId: null, updatedAt: new Date(), version: sql`${menuItems.version} + 1` })
      .where(and(eq(menuItems.outletId, outletId), eq(menuItems.scheduleId, scheduleId)));
    await tx
      .update(menuItemVariations)
      .set({ scheduleId: null, updatedAt: new Date(), version: sql`${menuItemVariations.version} + 1` })
      .where(and(eq(menuItemVariations.outletId, outletId), eq(menuItemVariations.scheduleId, scheduleId)));
    await tx
      .update(menuSchedules)
      .set({ isActive: false, updatedAt: new Date(), version: sql`${menuSchedules.version} + 1` })
      .where(and(eq(menuSchedules.id, scheduleId), eq(menuSchedules.outletId, outletId)));
    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'catalog_version', 'CATALOG_UPDATED');
  });
  revalidateMenu();
  return { ok: true, message: 'Schedule removed. Linked items are now always available.' };
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

const categorySchema = z.object({
  outletId: z.string().uuid(),
  name: z.string().trim().min(1, 'Category name is required.').max(64),
  displayOrder: z.number().int().min(0).max(999).optional(),
  scheduleId: z.string().uuid().nullable().optional(),
});

async function assertScheduleExists(tx: DbTx, outletId: string, scheduleId: string | null | undefined) {
  if (!scheduleId) return true;
  const [row] = await tx
    .select({ id: menuSchedules.id })
    .from(menuSchedules)
    .where(
      and(
        eq(menuSchedules.id, scheduleId),
        eq(menuSchedules.outletId, outletId),
        eq(menuSchedules.isActive, true),
      ),
    )
    .limit(1);
  return Boolean(row);
}

export async function createCategoryAction(
  input: z.infer<typeof categorySchema>,
): Promise<ActionResult> {
  const parsed = categorySchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.menu.manage');

  const result = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
    const [dup] = await tx
      .select({ id: menuCategories.id })
      .from(menuCategories)
      .where(
        and(
          eq(menuCategories.outletId, parsed.data.outletId),
          eq(menuCategories.isActive, true),
          sql`lower(btrim(${menuCategories.name})) = lower(btrim(${parsed.data.name}))`,
        ),
      )
      .limit(1);
    if (dup) return { ok: false, error: 'A category with this name already exists.' };

    if (!(await assertScheduleExists(tx, parsed.data.outletId, parsed.data.scheduleId))) {
      return { ok: false, error: 'Selected schedule no longer exists.' };
    }

    let nextOrder = parsed.data.displayOrder;
    if (nextOrder === undefined) {
      const [row] = await tx
        .select({ maxOrder: sql<number>`COALESCE(MAX(${menuCategories.displayOrder}), 0)::int` })
        .from(menuCategories)
        .where(and(eq(menuCategories.outletId, parsed.data.outletId), eq(menuCategories.isActive, true)));
      nextOrder = (row?.maxOrder ?? 0) + 1;
    }

    await tx.insert(menuCategories).values({
      tenantId: ctx.tenantId,
      outletId: parsed.data.outletId,
      name: parsed.data.name,
      displayOrder: nextOrder,
      scheduleId: parsed.data.scheduleId ?? null,
    });
    await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'catalog_version', 'CATALOG_UPDATED');
    return { ok: true, message: 'Category added.' };
  });

  if (result.ok) revalidateMenu();
  return result;
}

const updateCategorySchema = categorySchema.extend({
  categoryId: z.string().uuid(),
});

export async function updateCategoryAction(
  input: z.infer<typeof updateCategorySchema>,
): Promise<ActionResult> {
  const parsed = updateCategorySchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.menu.manage');

  const result = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
    const [dup] = await tx
      .select({ id: menuCategories.id })
      .from(menuCategories)
      .where(
        and(
          eq(menuCategories.outletId, parsed.data.outletId),
          eq(menuCategories.isActive, true),
          sql`lower(btrim(${menuCategories.name})) = lower(btrim(${parsed.data.name}))`,
          sql`${menuCategories.id} <> ${parsed.data.categoryId}`,
        ),
      )
      .limit(1);
    if (dup) return { ok: false, error: 'A category with this name already exists.' };

    if (!(await assertScheduleExists(tx, parsed.data.outletId, parsed.data.scheduleId))) {
      return { ok: false, error: 'Selected schedule no longer exists.' };
    }

    const updated = await tx
      .update(menuCategories)
      .set({
        name: parsed.data.name,
        ...(parsed.data.displayOrder !== undefined ? { displayOrder: parsed.data.displayOrder } : {}),
        ...(parsed.data.scheduleId !== undefined ? { scheduleId: parsed.data.scheduleId } : {}),
        updatedAt: new Date(),
        version: sql`${menuCategories.version} + 1`,
      })
      .where(
        and(
          eq(menuCategories.id, parsed.data.categoryId),
          eq(menuCategories.outletId, parsed.data.outletId),
          eq(menuCategories.isActive, true),
        ),
      )
      .returning({ id: menuCategories.id });

    if (updated.length === 0) return { ok: false, error: 'Category not found.' };

    await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'catalog_version', 'CATALOG_UPDATED');
    return { ok: true, message: 'Category updated.' };
  });

  if (result.ok) revalidateMenu();
  return result;
}

const reorderCategoriesSchema = z.object({
  outletId: z.string().uuid(),
  orderedIds: z.array(z.string().uuid()).min(1),
});

export async function reorderCategoriesAction(
  input: z.infer<typeof reorderCategoriesSchema>,
): Promise<ActionResult> {
  const parsed = reorderCategoriesSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.menu.manage');

  const uniqueIds = Array.from(new Set(parsed.data.orderedIds));
  if (uniqueIds.length !== parsed.data.orderedIds.length) {
    return { ok: false, error: 'Duplicate category IDs in reorder request.' };
  }

  await withTenantTx(ctx.tenantId, async (tx) => {
    for (let idx = 0; idx < uniqueIds.length; idx++) {
      await tx
        .update(menuCategories)
        .set({
          displayOrder: idx + 1,
          updatedAt: new Date(),
          version: sql`${menuCategories.version} + 1`,
        })
        .where(
          and(
            eq(menuCategories.id, uniqueIds[idx]!),
            eq(menuCategories.outletId, parsed.data.outletId),
            eq(menuCategories.isActive, true),
            sql`${menuCategories.displayOrder} IS DISTINCT FROM ${idx + 1}`,
          ),
        );
    }
    await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'catalog_version', 'CATALOG_UPDATED');
  });

  revalidateMenu();
  return { ok: true, message: 'Category order saved.' };
}

export async function deleteCategoryAction(
  outletId: string,
  categoryId: string,
): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(outletId, 'web.menu.manage');

  const result = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
    const [active] = await tx
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(menuItems)
      .where(
        and(
          eq(menuItems.outletId, outletId),
          eq(menuItems.categoryId, categoryId),
          eq(menuItems.isActive, true),
        ),
      );
    if ((active?.count ?? 0) > 0) {
      return {
        ok: false,
        error: `Cannot delete a category with ${active!.count} active ${active!.count === 1 ? 'dish' : 'dishes'}. Move or remove them first.`,
      };
    }

    await tx
      .update(menuCategories)
      .set({ isActive: false, updatedAt: new Date(), version: sql`${menuCategories.version} + 1` })
      .where(and(eq(menuCategories.id, categoryId), eq(menuCategories.outletId, outletId)));
    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'catalog_version', 'CATALOG_UPDATED');
    return { ok: true, message: 'Category removed.' };
  });

  if (result.ok) revalidateMenu();
  return result;
}

// ---------------------------------------------------------------------------
// Dishes, Variations (with template & schedule) & Add-on Links (with overrides)
// ---------------------------------------------------------------------------

const addonLinkInputSchema = z.object({
  addonGroupId: z.string().uuid(),
  minChoicesOverride: z.number().int().min(0).max(50).nullable().optional(),
  maxChoicesOverride: z.number().int().min(1).max(50).nullable().optional(),
  allowRepeatOverride: z.boolean().nullable().optional(),
});

const variationInputSchema = z.object({
  id: z.string().uuid().optional(),
  templateId: z.string().uuid().nullable().optional(),
  department: z.string().trim().max(48).nullable().optional(),
  name: z.string().trim().min(1, 'Variation name is required.').max(64),
  shortCode: z.string().trim().max(32).nullable().optional(),
  barcode: z.string().trim().max(64).nullable().optional(),
  mrpMinor: z.number().int().min(0).max(100_000_000).nullable().optional(),
  priceMinor: z.number().int().min(0).max(100_000_000),
  packingChargeMinor: z.number().int().min(0).max(100_000_000).nullable().optional(),
  gstRateBps: z.number().int().min(0).max(10_000).nullable().optional(),
  kitchenStation: z.string().trim().max(32).nullable().optional(),
  scheduleId: z.string().uuid().nullable().optional(),
  isDefault: z.boolean().default(false),
  isAvailable: z.boolean().optional(),
  addonLinks: z.array(addonLinkInputSchema).optional(),
});

const itemSchema = z.object({
  outletId: z.string().uuid(),
  categoryId: z.string().uuid(),
  name: z.string().trim().min(1, 'Dish name is required.').max(120),
  shortCode: z.string().trim().max(32).nullable().optional(),
  kotPrintName: z.string().trim().max(64).nullable().optional(),
  barcode: z.string().trim().max(64).nullable().optional(),
  description: z.string().trim().max(500).optional(),
  dietaryType: z.enum(['VEG', 'NON_VEG', 'EGG']),
  tags: z.array(z.string().trim().min(1).max(32)).max(20).optional(),
  prepTimeMinutes: z.number().int().min(0).max(240).nullable().optional(),
  allowDecimals: z.boolean().optional(),
  basePriceMinor: z.number().int().min(0).max(100_000_000),
  mrpMinor: z.number().int().min(0).max(100_000_000).nullable().optional(),
  packingChargeMinor: z.number().int().min(0).max(100_000_000).optional(),
  packingChargeMode: z.enum(['PER_ITEM', 'FLAT']).optional(),
  gstRateBps: z.number().int().min(0).max(10_000),
  isTaxInclusive: z.boolean().nullable().optional(),
  hsnSacCode: z.string().trim().max(16).nullable().optional(),
  kitchenStation: z.string().trim().min(1).max(32).optional(),
  scheduleId: z.string().uuid().nullable().optional(),
  directInventoryItemId: z.string().uuid().nullable().optional(),
  isAvailable: z.boolean().optional(),
  isDiscountable: z.boolean().optional(),
  isOpenPrice: z.boolean().optional(),
  hasVariations: z.boolean().optional(),
  variations: z.array(variationInputSchema).optional(),
  addonLinks: z.array(addonLinkInputSchema).optional(),
});

type AddonLinkInput = z.infer<typeof addonLinkInputSchema>;
type VariationInput = z.infer<typeof variationInputSchema>;

function validateAddonLinks(links: AddonLinkInput[]): string | null {
  for (const l of links) {
    if (l.minChoicesOverride != null && l.maxChoicesOverride != null) {
      const err = validateCardinality(l.minChoicesOverride, l.maxChoicesOverride);
      if (err) return err;
    }
  }
  return null;
}

async function syncItemAddonLinks(
  tx: DbTx,
  tenantId: string,
  outletId: string,
  menuItemId: string,
  rawLinks: AddonLinkInput[],
  menuItemVariationId: string | null = null,
) {
  const deduped = new Map<string, AddonLinkInput>();
  for (const l of rawLinks) {
    if (!deduped.has(l.addonGroupId)) deduped.set(l.addonGroupId, l);
  }
  const uniqueIds = Array.from(deduped.keys());

  let validSet = new Set<string>();
  if (uniqueIds.length > 0) {
    const valid = await tx
      .select({ id: addonGroups.id })
      .from(addonGroups)
      .where(
        and(
          eq(addonGroups.outletId, outletId),
          eq(addonGroups.isActive, true),
          inArray(addonGroups.id, uniqueIds),
        ),
      );
    validSet = new Set(valid.map((g) => g.id));
  }

  await tx
    .delete(menuItemAddonGroups)
    .where(
      and(
        eq(menuItemAddonGroups.menuItemId, menuItemId),
        eq(menuItemAddonGroups.outletId, outletId),
        menuItemVariationId
          ? eq(menuItemAddonGroups.menuItemVariationId, menuItemVariationId)
          : sql`${menuItemAddonGroups.menuItemVariationId} IS NULL`,
      ),
    );

  const toInsert = Array.from(deduped.values()).filter((l) => validSet.has(l.addonGroupId));
  if (toInsert.length > 0) {
    await tx.insert(menuItemAddonGroups).values(
      toInsert.map((l, idx) => ({
        tenantId,
        outletId,
        menuItemId,
        menuItemVariationId,
        addonGroupId: l.addonGroupId,
        minChoicesOverride: l.minChoicesOverride ?? null,
        maxChoicesOverride: l.maxChoicesOverride ?? null,
        allowRepeatOverride: l.allowRepeatOverride ?? null,
        displayOrder: idx + 1,
      })),
    );
  }
}

function normalizeVariations(hasVariations: boolean, raw: VariationInput[] | undefined): VariationInput[] {
  if (!hasVariations || !raw || raw.length === 0) return [];
  const firstDefault = raw.findIndex((v) => v.isDefault);
  return raw.map((v, idx) => ({
    ...v,
    templateId: v.templateId ?? null,
    department: v.department ? v.department.trim() : null,
    shortCode: v.shortCode ? v.shortCode.trim() : null,
    barcode: v.barcode ? v.barcode.trim() : null,
    kitchenStation: v.kitchenStation ? v.kitchenStation.trim().toUpperCase() : null,
    scheduleId: v.scheduleId ?? null,
    isDefault: firstDefault >= 0 ? idx === firstDefault : idx === 0,
  }));
}

async function syncItemVariations(
  tx: DbTx,
  tenantId: string,
  outletId: string,
  menuItemId: string,
  variations: VariationInput[],
) {
  await tx
    .update(menuItemVariations)
    .set({ isDefault: false })
    .where(and(eq(menuItemVariations.menuItemId, menuItemId), eq(menuItemVariations.outletId, outletId)));

  const keptIds = variations.map((v) => v.id).filter((id): id is string => Boolean(id));

  const removedVars = await tx
    .update(menuItemVariations)
    .set({
      isActive: false,
      isDefault: false,
      updatedAt: new Date(),
      version: sql`${menuItemVariations.version} + 1`,
    })
    .where(
      keptIds.length > 0
        ? and(
            eq(menuItemVariations.menuItemId, menuItemId),
            eq(menuItemVariations.outletId, outletId),
            eq(menuItemVariations.isActive, true),
            notInArray(menuItemVariations.id, keptIds),
          )
        : and(
            eq(menuItemVariations.menuItemId, menuItemId),
            eq(menuItemVariations.outletId, outletId),
            eq(menuItemVariations.isActive, true),
          ),
    )
    .returning({ id: menuItemVariations.id });

  if (removedVars.length > 0) {
    const removedIds = removedVars.map((r) => r.id);
    await tx
      .delete(menuItemAddonGroups)
      .where(
        and(
          eq(menuItemAddonGroups.outletId, outletId),
          inArray(menuItemAddonGroups.menuItemVariationId, removedIds),
        ),
      );
    await tx
      .delete(menuItemPriceOverrides)
      .where(
        and(
          eq(menuItemPriceOverrides.outletId, outletId),
          inArray(menuItemPriceOverrides.menuItemVariationId, removedIds),
        ),
      );
  }

  for (let idx = 0; idx < variations.length; idx++) {
    const v = variations[idx]!;
    let templateId = v.templateId ?? null;
    if (templateId) {
      const [tpl] = await tx
        .select({ id: variationTemplates.id })
        .from(variationTemplates)
        .where(
          and(
            eq(variationTemplates.id, templateId),
            eq(variationTemplates.outletId, outletId),
            eq(variationTemplates.isActive, true),
          ),
        )
        .limit(1);
      if (!tpl) templateId = null;
    }

    let variationId = v.id;
    if (variationId) {
      const updatedVar = await tx
        .update(menuItemVariations)
        .set({
          templateId,
          department: v.department ?? null,
          name: v.name,
          shortCode: v.shortCode ?? null,
          barcode: v.barcode ?? null,
          mrpMinor: v.mrpMinor ?? null,
          priceMinor: v.priceMinor,
          packingChargeMinor: v.packingChargeMinor ?? null,
          gstRateBps: v.gstRateBps ?? null,
          kitchenStation: v.kitchenStation ?? null,
          scheduleId: v.scheduleId ?? null,
          isDefault: v.isDefault,
          ...(v.isAvailable !== undefined ? { isAvailable: v.isAvailable } : {}),
          displayOrder: idx + 1,
          isActive: true,
          updatedAt: new Date(),
          version: sql`${menuItemVariations.version} + 1`,
        })
        .where(
          and(
            eq(menuItemVariations.id, variationId),
            eq(menuItemVariations.menuItemId, menuItemId),
            eq(menuItemVariations.outletId, outletId),
          ),
        )
        .returning({ id: menuItemVariations.id });
      if (updatedVar.length === 0) {
        throw new Error(`Variation "${v.name}" does not belong to this dish.`);
      }
    } else {
      const [inserted] = await tx
        .insert(menuItemVariations)
        .values({
          tenantId,
          outletId,
          menuItemId,
          templateId,
          department: v.department ?? null,
          name: v.name,
          shortCode: v.shortCode ?? null,
          barcode: v.barcode ?? null,
          mrpMinor: v.mrpMinor ?? null,
          priceMinor: v.priceMinor,
          packingChargeMinor: v.packingChargeMinor ?? null,
          gstRateBps: v.gstRateBps ?? null,
          kitchenStation: v.kitchenStation ?? null,
          scheduleId: v.scheduleId ?? null,
          isDefault: v.isDefault,
          isAvailable: v.isAvailable ?? true,
          displayOrder: idx + 1,
          isActive: true,
        })
        .returning({ id: menuItemVariations.id });
      variationId = inserted?.id;
    }

    if (variationId && v.addonLinks !== undefined) {
      await syncItemAddonLinks(tx, tenantId, outletId, menuItemId, v.addonLinks, variationId);
    }
  }
}

async function assertDirectInventoryItemExists(
  tx: DbTx,
  outletId: string,
  inventoryItemId: string | null | undefined,
) {
  if (!inventoryItemId) return true;
  const [row] = await tx
    .select({ id: inventoryItems.id })
    .from(inventoryItems)
    .where(
      and(
        eq(inventoryItems.id, inventoryItemId),
        eq(inventoryItems.outletId, outletId),
        eq(inventoryItems.isActive, true),
      ),
    )
    .limit(1);
  return Boolean(row);
}

export async function createMenuItemAction(
  input: z.infer<typeof itemSchema>,
): Promise<ActionResult> {
  const parsed = itemSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };

  if (parsed.data.addonLinks) {
    const err = validateAddonLinks(parsed.data.addonLinks);
    if (err) return { ok: false, error: err };
  }
  const variations = normalizeVariations(Boolean(parsed.data.hasVariations), parsed.data.variations);
  for (const v of variations) {
    if (v.addonLinks) {
      const err = validateAddonLinks(v.addonLinks);
      if (err) return { ok: false, error: err };
    }
  }

  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.menu.manage');
  const defaultPrice = variations.find((v) => v.isDefault)?.priceMinor ?? variations[0]?.priceMinor;
  const effectiveBasePrice =
    variations.length > 0 && defaultPrice !== undefined ? defaultPrice : parsed.data.basePriceMinor;

  try {
    const result = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
      const [cat] = await tx
        .select({ id: menuCategories.id })
        .from(menuCategories)
        .where(
          and(
            eq(menuCategories.id, parsed.data.categoryId),
            eq(menuCategories.outletId, parsed.data.outletId),
            eq(menuCategories.isActive, true),
          ),
        )
        .limit(1);
      if (!cat) return { ok: false, error: 'Selected category no longer exists.' };

      if (!(await assertScheduleExists(tx, parsed.data.outletId, parsed.data.scheduleId))) {
        return { ok: false, error: 'Selected schedule no longer exists.' };
      }
      for (const v of variations) {
        if (!(await assertScheduleExists(tx, parsed.data.outletId, v.scheduleId))) {
          return { ok: false, error: `Selected schedule for "${v.name}" no longer exists.` };
        }
      }
      if (!(await assertDirectInventoryItemExists(tx, parsed.data.outletId, parsed.data.directInventoryItemId))) {
        return { ok: false, error: 'Selected stock item no longer exists.' };
      }

      const [created] = await tx
        .insert(menuItems)
        .values({
          tenantId: ctx.tenantId,
          outletId: parsed.data.outletId,
          categoryId: parsed.data.categoryId,
          name: parsed.data.name,
          shortCode: parsed.data.shortCode ? parsed.data.shortCode.trim() : null,
          kotPrintName: parsed.data.kotPrintName ? parsed.data.kotPrintName.trim() : null,
          barcode: parsed.data.barcode ? parsed.data.barcode.trim() : null,
          description: parsed.data.description ?? '',
          dietaryType: parsed.data.dietaryType,
          tags: parsed.data.tags ?? [],
          prepTimeMinutes: parsed.data.prepTimeMinutes ?? null,
          allowDecimals: parsed.data.allowDecimals ?? false,
          basePriceMinor: effectiveBasePrice,
          mrpMinor: parsed.data.mrpMinor ?? null,
          packingChargeMinor: parsed.data.packingChargeMinor ?? 0,
          packingChargeMode: parsed.data.packingChargeMode ?? 'PER_ITEM',
          gstRateBps: parsed.data.gstRateBps,
          isTaxInclusive: parsed.data.isTaxInclusive ?? null,
          hsnSacCode: parsed.data.hsnSacCode ? parsed.data.hsnSacCode.trim() : null,
          kitchenStation: parsed.data.kitchenStation ? parsed.data.kitchenStation.toUpperCase() : 'KITCHEN',
          scheduleId: parsed.data.scheduleId ?? null,
          directInventoryItemId: parsed.data.directInventoryItemId ?? null,
          isAvailable: parsed.data.isAvailable ?? true,
          isDiscountable: parsed.data.isDiscountable ?? true,
          isOpenPrice: parsed.data.isOpenPrice ?? false,
          hasVariations: variations.length > 0,
        })
        .returning({ id: menuItems.id });

      if (created && variations.length > 0) {
        await syncItemVariations(tx, ctx.tenantId, parsed.data.outletId, created.id, variations);
      }
      if (created && parsed.data.addonLinks && parsed.data.addonLinks.length > 0) {
        await syncItemAddonLinks(
          tx,
          ctx.tenantId,
          parsed.data.outletId,
          created.id,
          parsed.data.addonLinks,
        );
      }

      await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'catalog_version', 'CATALOG_UPDATED');
      return { ok: true, message: 'Dish created & synced to POS.' };
    });

    if (result.ok) revalidateMenu();
    return result;
  } catch (err) {
    const dupMsg = getPgUniqueViolationMessage(err);
    if (dupMsg) return { ok: false, error: dupMsg };
    throw err;
  }
}

const updateItemSchema = itemSchema.extend({
  itemId: z.string().uuid(),
});

export async function updateMenuItemAction(
  input: z.infer<typeof updateItemSchema>,
): Promise<ActionResult> {
  const parsed = updateItemSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };

  if (parsed.data.addonLinks) {
    const err = validateAddonLinks(parsed.data.addonLinks);
    if (err) return { ok: false, error: err };
  }
  const variations = normalizeVariations(Boolean(parsed.data.hasVariations), parsed.data.variations);
  for (const v of variations) {
    if (v.addonLinks) {
      const err = validateAddonLinks(v.addonLinks);
      if (err) return { ok: false, error: err };
    }
  }

  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.menu.manage');
  const defaultPrice = variations.find((v) => v.isDefault)?.priceMinor ?? variations[0]?.priceMinor;
  const effectiveBasePrice =
    variations.length > 0 && defaultPrice !== undefined ? defaultPrice : parsed.data.basePriceMinor;

  try {
    const result = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
      const [cat] = await tx
        .select({ id: menuCategories.id })
        .from(menuCategories)
        .where(
          and(
            eq(menuCategories.id, parsed.data.categoryId),
            eq(menuCategories.outletId, parsed.data.outletId),
            eq(menuCategories.isActive, true),
          ),
        )
        .limit(1);
      if (!cat) return { ok: false, error: 'Selected category no longer exists.' };

      if (!(await assertScheduleExists(tx, parsed.data.outletId, parsed.data.scheduleId))) {
        return { ok: false, error: 'Selected schedule no longer exists.' };
      }
      for (const v of variations) {
        if (!(await assertScheduleExists(tx, parsed.data.outletId, v.scheduleId))) {
          return { ok: false, error: `Selected schedule for "${v.name}" no longer exists.` };
        }
      }
      if (!(await assertDirectInventoryItemExists(tx, parsed.data.outletId, parsed.data.directInventoryItemId))) {
        return { ok: false, error: 'Selected stock item no longer exists.' };
      }

      const updated = await tx
        .update(menuItems)
        .set({
          categoryId: parsed.data.categoryId,
          name: parsed.data.name,
          ...(parsed.data.shortCode !== undefined
            ? { shortCode: parsed.data.shortCode ? parsed.data.shortCode.trim() : null }
            : {}),
          ...(parsed.data.kotPrintName !== undefined
            ? { kotPrintName: parsed.data.kotPrintName ? parsed.data.kotPrintName.trim() : null }
            : {}),
          ...(parsed.data.barcode !== undefined
            ? { barcode: parsed.data.barcode ? parsed.data.barcode.trim() : null }
            : {}),
          ...(parsed.data.description !== undefined ? { description: parsed.data.description ?? '' } : {}),
          dietaryType: parsed.data.dietaryType,
          ...(parsed.data.tags !== undefined ? { tags: parsed.data.tags } : {}),
          ...(parsed.data.prepTimeMinutes !== undefined
            ? { prepTimeMinutes: parsed.data.prepTimeMinutes }
            : {}),
          ...(parsed.data.allowDecimals !== undefined
            ? { allowDecimals: parsed.data.allowDecimals }
            : {}),
          basePriceMinor: effectiveBasePrice,
          ...(parsed.data.mrpMinor !== undefined ? { mrpMinor: parsed.data.mrpMinor } : {}),
          ...(parsed.data.packingChargeMinor !== undefined
            ? { packingChargeMinor: parsed.data.packingChargeMinor }
            : {}),
          ...(parsed.data.packingChargeMode !== undefined
            ? { packingChargeMode: parsed.data.packingChargeMode }
            : {}),
          gstRateBps: parsed.data.gstRateBps,
          ...(parsed.data.isTaxInclusive !== undefined
            ? { isTaxInclusive: parsed.data.isTaxInclusive }
            : {}),
          ...(parsed.data.hsnSacCode !== undefined
            ? { hsnSacCode: parsed.data.hsnSacCode ? parsed.data.hsnSacCode.trim() : null }
            : {}),
          kitchenStation: parsed.data.kitchenStation ? parsed.data.kitchenStation.toUpperCase() : 'KITCHEN',
          ...(parsed.data.scheduleId !== undefined ? { scheduleId: parsed.data.scheduleId } : {}),
          ...(parsed.data.directInventoryItemId !== undefined
            ? { directInventoryItemId: parsed.data.directInventoryItemId }
            : {}),
          ...(parsed.data.isAvailable !== undefined
            ? {
                isAvailable: parsed.data.isAvailable,
                ...(parsed.data.isAvailable ? { autoTurnOnAt: null } : {}),
              }
            : {}),
          ...(parsed.data.isDiscountable !== undefined
            ? { isDiscountable: parsed.data.isDiscountable }
            : {}),
          ...(parsed.data.isOpenPrice !== undefined ? { isOpenPrice: parsed.data.isOpenPrice } : {}),
          ...(parsed.data.variations !== undefined || parsed.data.hasVariations === false
            ? { hasVariations: variations.length > 0 }
            : {}),
          updatedAt: new Date(),
          version: sql`${menuItems.version} + 1`,
        })
        .where(
          and(
            eq(menuItems.id, parsed.data.itemId),
            eq(menuItems.outletId, parsed.data.outletId),
            eq(menuItems.isActive, true),
          ),
        )
        .returning({ id: menuItems.id });

      if (updated.length === 0) return { ok: false, error: 'Dish not found.' };

      if (parsed.data.variations !== undefined || parsed.data.hasVariations === false) {
        await syncItemVariations(tx, ctx.tenantId, parsed.data.outletId, parsed.data.itemId, variations);
      }
      if (parsed.data.addonLinks !== undefined) {
        await syncItemAddonLinks(
          tx,
          ctx.tenantId,
          parsed.data.outletId,
          parsed.data.itemId,
          parsed.data.addonLinks,
        );
      }
      await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'catalog_version', 'CATALOG_UPDATED');
      return { ok: true, message: 'Dish updated & synced to POS.' };
    });

    if (result.ok) {
      revalidateMenu();
      revalidatePath(`/menu/dishes/${parsed.data.itemId}`);
    }
    return result;
  } catch (err) {
    const dupMsg = getPgUniqueViolationMessage(err);
    if (dupMsg) return { ok: false, error: dupMsg };
    throw err;
  }
}

export async function deleteMenuItemAction(
  outletId: string,
  itemId: string,
): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(outletId, 'web.menu.manage');
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(menuItems)
      .set({ isActive: false, updatedAt: new Date(), version: sql`${menuItems.version} + 1` })
      .where(and(eq(menuItems.id, itemId), eq(menuItems.outletId, outletId)));
    await tx
      .update(menuItemVariations)
      .set({ isActive: false, isDefault: false, updatedAt: new Date(), version: sql`${menuItemVariations.version} + 1` })
      .where(and(eq(menuItemVariations.menuItemId, itemId), eq(menuItemVariations.outletId, outletId)));
    await tx
      .delete(menuItemAddonGroups)
      .where(and(eq(menuItemAddonGroups.menuItemId, itemId), eq(menuItemAddonGroups.outletId, outletId)));
    await tx
      .delete(menuItemPriceOverrides)
      .where(and(eq(menuItemPriceOverrides.menuItemId, itemId), eq(menuItemPriceOverrides.outletId, outletId)));
    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'catalog_version', 'CATALOG_UPDATED');
  });
  revalidateMenu();
  return { ok: true, message: 'Dish removed.' };
}

export async function toggleItemAvailabilityAction(
  outletId: string,
  itemId: string,
  isAvailable: boolean,
  autoTurnOnAt?: string | null,
): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(outletId, 'web.menu.manage');
  const turnOnAt = isAvailable ? null : parseAutoTurnOnAt(autoTurnOnAt);
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(menuItems)
      .set({
        isAvailable,
        autoTurnOnAt: turnOnAt,
        version: sql`${menuItems.version} + 1`,
      })
      .where(and(eq(menuItems.id, itemId), eq(menuItems.outletId, outletId)));
    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'catalog_version', 'CATALOG_UPDATED');
  });
  revalidateMenu();
  return { ok: true };
}

export async function bulkToggleCategoryAvailabilityAction(
  outletId: string,
  categoryId: string,
  isAvailable: boolean,
  autoTurnOnAt?: string | null,
): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(outletId, 'web.menu.manage');
  const turnOnAt = isAvailable ? null : parseAutoTurnOnAt(autoTurnOnAt);
  const count = await withTenantTx(ctx.tenantId, async (tx) => {
    const updated = await tx
      .update(menuItems)
      .set({
        isAvailable,
        autoTurnOnAt: turnOnAt,
        version: sql`${menuItems.version} + 1`,
      })
      .where(
        and(
          eq(menuItems.outletId, outletId),
          eq(menuItems.categoryId, categoryId),
          eq(menuItems.isActive, true),
        ),
      )
      .returning({ id: menuItems.id });
    if (updated.length > 0) {
      await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'catalog_version', 'CATALOG_UPDATED');
    }
    return updated.length;
  });
  revalidateMenu();
  return {
    ok: true,
    message: isAvailable
      ? `Turned ${count} dish(es) available.`
      : `Marked ${count} dish(es) unavailable.`,
  };
}

export async function restoreAllPausedItemsAction(outletId: string): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(outletId, 'web.menu.manage');
  const count = await withTenantTx(ctx.tenantId, async (tx) => {
    const r1 = await tx
      .update(menuItems)
      .set({ isAvailable: true, autoTurnOnAt: null, version: sql`${menuItems.version} + 1` })
      .where(and(eq(menuItems.outletId, outletId), eq(menuItems.isActive, true), eq(menuItems.isAvailable, false)))
      .returning({ id: menuItems.id });
    const r2 = await tx
      .update(menuItemVariations)
      .set({ isAvailable: true, autoTurnOnAt: null, version: sql`${menuItemVariations.version} + 1` })
      .where(and(eq(menuItemVariations.outletId, outletId), eq(menuItemVariations.isActive, true), eq(menuItemVariations.isAvailable, false)))
      .returning({ id: menuItemVariations.id });
    const r3 = await tx
      .update(addonOptions)
      .set({ isAvailable: true, autoTurnOnAt: null, version: sql`${addonOptions.version} + 1` })
      .where(and(eq(addonOptions.outletId, outletId), eq(addonOptions.isActive, true), eq(addonOptions.isAvailable, false)))
      .returning({ id: addonOptions.id });
    const total = r1.length + r2.length + r3.length;
    if (total > 0) {
      await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'catalog_version', 'CATALOG_UPDATED');
    }
    return total;
  });
  revalidateMenu();
  return { ok: true, message: count > 0 ? `Restored ${count} paused item(s).` : 'Nothing was paused.' };
}
