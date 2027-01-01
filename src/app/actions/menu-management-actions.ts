'use server';

import { revalidatePath } from 'next/cache';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  addonGroups,
  addonOptions,
  cookingInstructionPresets,
  floorSections,
  menuItemAddonGroups,
  menuItemPriceOverrides,
  menuItemVariations,
  menuItems,
  variationTemplates,
} from '@/db/schema';
import { bumpCursorAndNotify, withTenantTx } from '@/db/rls';
import { requireOutletPermission } from '@/lib/authz';
import {
  getPgUniqueViolationMessage,
  isNoOpOverride,
  ORDER_CHANNEL_LABELS,
  orderChannelSchema,
  roundPriceMinor,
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
// Add-on Groups & Options
// ---------------------------------------------------------------------------

const addonGroupSchema = z.object({
  outletId: z.string().uuid(),
  name: z.string().trim().min(1, 'Group name is required.').max(80),
  description: z.string().trim().max(200).optional(),
  minChoices: z.number().int().min(0).max(50).optional(),
  isRequired: z.boolean().optional(),
  maxChoices: z.number().int().min(1).max(50).nullable().default(null),
  allowRepeat: z.boolean().default(false),
  maxQtyPerOption: z.number().int().min(1).max(50).nullable().optional(),
});

export async function createAddonGroupAction(
  input: z.infer<typeof addonGroupSchema>,
): Promise<ActionResult> {
  const parsed = addonGroupSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };

  const minChoices =
    parsed.data.minChoices !== undefined
      ? parsed.data.minChoices
      : parsed.data.isRequired
        ? 1
        : 0;
  const cardinalityError = validateCardinality(minChoices, parsed.data.maxChoices);
  if (cardinalityError) return { ok: false, error: cardinalityError };

  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.menu.manage');

  try {
    await withTenantTx(ctx.tenantId, async (tx) => {
      const [maxRow] = await tx
        .select({ maxOrder: sql<number>`COALESCE(MAX(${addonGroups.displayOrder}), 0)::int` })
        .from(addonGroups)
        .where(and(eq(addonGroups.outletId, parsed.data.outletId), eq(addonGroups.isActive, true)));

      await tx.insert(addonGroups).values({
        tenantId: ctx.tenantId,
        outletId: parsed.data.outletId,
        name: parsed.data.name,
        description: parsed.data.description ?? '',
        minChoices,
        isRequired: minChoices >= 1,
        maxChoices: parsed.data.maxChoices,
        allowRepeat: parsed.data.allowRepeat,
        maxQtyPerOption: parsed.data.allowRepeat ? (parsed.data.maxQtyPerOption ?? 10) : null,
        displayOrder: (maxRow?.maxOrder ?? 0) + 1,
      });
      await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'catalog_version', 'CATALOG_UPDATED');
    });
  } catch (err) {
    const dupMsg = getPgUniqueViolationMessage(err);
    if (dupMsg) return { ok: false, error: dupMsg };
    throw err;
  }

  revalidateMenu();
  return { ok: true, message: 'Add-on group created.' };
}

const updateAddonGroupSchema = addonGroupSchema.extend({
  groupId: z.string().uuid(),
});

export async function updateAddonGroupAction(
  input: z.infer<typeof updateAddonGroupSchema>,
): Promise<ActionResult> {
  const parsed = updateAddonGroupSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };

  const minChoices =
    parsed.data.minChoices !== undefined
      ? parsed.data.minChoices
      : parsed.data.isRequired
        ? 1
        : 0;
  const cardinalityError = validateCardinality(minChoices, parsed.data.maxChoices);
  if (cardinalityError) return { ok: false, error: cardinalityError };

  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.menu.manage');

  try {
    const result = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
      const updated = await tx
        .update(addonGroups)
        .set({
          name: parsed.data.name,
          ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
          minChoices,
          isRequired: minChoices >= 1,
          maxChoices: parsed.data.maxChoices,
          allowRepeat: parsed.data.allowRepeat,
          maxQtyPerOption: parsed.data.allowRepeat ? (parsed.data.maxQtyPerOption ?? 10) : null,
          updatedAt: new Date(),
          version: sql`${addonGroups.version} + 1`,
        })
        .where(
          and(
            eq(addonGroups.id, parsed.data.groupId),
            eq(addonGroups.outletId, parsed.data.outletId),
            eq(addonGroups.isActive, true),
          ),
        )
        .returning({ id: addonGroups.id });

      if (updated.length === 0) return { ok: false, error: 'Add-on group not found.' };
      await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'catalog_version', 'CATALOG_UPDATED');
      return { ok: true, message: 'Add-on group updated.' };
    });

    if (result.ok) revalidateMenu();
    return result;
  } catch (err) {
    const dupMsg = getPgUniqueViolationMessage(err);
    if (dupMsg) return { ok: false, error: dupMsg };
    throw err;
  }
}

const addonOptionSchema = z.object({
  outletId: z.string().uuid(),
  addonGroupId: z.string().uuid(),
  name: z.string().trim().min(1, 'Option name is required.').max(80),
  shortCode: z.string().trim().max(24).nullable().optional(),
  dietaryType: z.enum(['VEG', 'NON_VEG', 'EGG']).default('VEG'),
  priceMinor: z.number().int().min(0).max(100_000_000),
  isDefault: z.boolean().optional(),
});

export async function createAddonOptionAction(
  input: z.infer<typeof addonOptionSchema>,
): Promise<ActionResult> {
  const parsed = addonOptionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.menu.manage');

  try {
    const result = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
      const [group] = await tx
        .select({ id: addonGroups.id, maxChoices: addonGroups.maxChoices })
        .from(addonGroups)
        .where(
          and(
            eq(addonGroups.id, parsed.data.addonGroupId),
            eq(addonGroups.outletId, parsed.data.outletId),
            eq(addonGroups.isActive, true),
          ),
        )
        .limit(1);
      if (!group) return { ok: false, error: 'Add-on group not found.' };

      const [maxRow] = await tx
        .select({ maxOrder: sql<number>`COALESCE(MAX(${addonOptions.displayOrder}), 0)::int` })
        .from(addonOptions)
        .where(
          and(
            eq(addonOptions.addonGroupId, parsed.data.addonGroupId),
            eq(addonOptions.isActive, true),
          ),
        );

      if (parsed.data.isDefault && group.maxChoices === 1) {
        await tx
          .update(addonOptions)
          .set({ isDefault: false })
          .where(
            and(
              eq(addonOptions.addonGroupId, parsed.data.addonGroupId),
              eq(addonOptions.outletId, parsed.data.outletId),
            ),
          );
      }

      await tx.insert(addonOptions).values({
        tenantId: ctx.tenantId,
        outletId: parsed.data.outletId,
        addonGroupId: parsed.data.addonGroupId,
        name: parsed.data.name,
        shortCode: parsed.data.shortCode ? parsed.data.shortCode.trim() : null,
        dietaryType: parsed.data.dietaryType,
        priceMinor: parsed.data.priceMinor,
        isDefault: parsed.data.isDefault ?? false,
        displayOrder: (maxRow?.maxOrder ?? 0) + 1,
      });
      await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'catalog_version', 'CATALOG_UPDATED');
      return { ok: true, message: 'Add-on option added.' };
    });

    if (result.ok) revalidateMenu();
    return result;
  } catch (err) {
    const dupMsg = getPgUniqueViolationMessage(err);
    if (dupMsg) return { ok: false, error: dupMsg };
    throw err;
  }
}

const updateAddonOptionSchema = addonOptionSchema.extend({
  optionId: z.string().uuid(),
});

export async function updateAddonOptionAction(
  input: z.infer<typeof updateAddonOptionSchema>,
): Promise<ActionResult> {
  const parsed = updateAddonOptionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.menu.manage');

  try {
    const result = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
      const [group] = await tx
        .select({ id: addonGroups.id, maxChoices: addonGroups.maxChoices })
        .from(addonGroups)
        .where(
          and(
            eq(addonGroups.id, parsed.data.addonGroupId),
            eq(addonGroups.outletId, parsed.data.outletId),
            eq(addonGroups.isActive, true),
          ),
        )
        .limit(1);
      if (!group) return { ok: false, error: 'Add-on group not found.' };

      const [existingOpt] = await tx
        .select({ id: addonOptions.id })
        .from(addonOptions)
        .where(
          and(
            eq(addonOptions.id, parsed.data.optionId),
            eq(addonOptions.addonGroupId, parsed.data.addonGroupId),
            eq(addonOptions.outletId, parsed.data.outletId),
            eq(addonOptions.isActive, true),
          ),
        )
        .limit(1);
      if (!existingOpt) return { ok: false, error: 'Option not found.' };

      if (parsed.data.isDefault && group.maxChoices === 1) {
        await tx
          .update(addonOptions)
          .set({ isDefault: false, version: sql`${addonOptions.version} + 1` })
          .where(
            and(
              eq(addonOptions.addonGroupId, parsed.data.addonGroupId),
              eq(addonOptions.outletId, parsed.data.outletId),
              eq(addonOptions.isDefault, true),
            ),
          );
      }

      const updated = await tx
        .update(addonOptions)
        .set({
          name: parsed.data.name,
          ...(parsed.data.shortCode !== undefined
            ? { shortCode: parsed.data.shortCode ? parsed.data.shortCode.trim() : null }
            : {}),
          dietaryType: parsed.data.dietaryType,
          priceMinor: parsed.data.priceMinor,
          ...(parsed.data.isDefault !== undefined ? { isDefault: parsed.data.isDefault } : {}),
          updatedAt: new Date(),
          version: sql`${addonOptions.version} + 1`,
        })
        .where(
          and(
            eq(addonOptions.id, parsed.data.optionId),
            eq(addonOptions.addonGroupId, parsed.data.addonGroupId),
            eq(addonOptions.outletId, parsed.data.outletId),
            eq(addonOptions.isActive, true),
          ),
        )
        .returning({ id: addonOptions.id });

      if (updated.length === 0) {
        throw new Error('Option not found.');
      }
      await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'catalog_version', 'CATALOG_UPDATED');
      return { ok: true, message: 'Option updated.' };
    });

    if (result.ok) revalidateMenu();
    return result;
  } catch (err) {
    const dupMsg = getPgUniqueViolationMessage(err);
    if (dupMsg) return { ok: false, error: dupMsg };
    throw err;
  }
}

export async function deleteAddonGroupAction(
  outletId: string,
  groupId: string,
): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(outletId, 'web.menu.manage');
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(addonGroups)
      .set({ isActive: false, updatedAt: new Date(), version: sql`${addonGroups.version} + 1` })
      .where(and(eq(addonGroups.id, groupId), eq(addonGroups.outletId, outletId)));
    await tx
      .update(addonOptions)
      .set({ isActive: false, updatedAt: new Date(), version: sql`${addonOptions.version} + 1` })
      .where(and(eq(addonOptions.addonGroupId, groupId), eq(addonOptions.outletId, outletId)));
    await tx
      .delete(menuItemAddonGroups)
      .where(and(eq(menuItemAddonGroups.addonGroupId, groupId), eq(menuItemAddonGroups.outletId, outletId)));
    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'catalog_version', 'CATALOG_UPDATED');
  });
  revalidateMenu();
  return { ok: true, message: 'Add-on group removed.' };
}

export async function deleteAddonOptionAction(
  outletId: string,
  optionId: string,
): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(outletId, 'web.menu.manage');
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(addonOptions)
      .set({ isActive: false, updatedAt: new Date(), version: sql`${addonOptions.version} + 1` })
      .where(and(eq(addonOptions.id, optionId), eq(addonOptions.outletId, outletId)));
    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'catalog_version', 'CATALOG_UPDATED');
  });
  revalidateMenu();
  return { ok: true, message: 'Option removed.' };
}

// ---------------------------------------------------------------------------
// Special Notes Presets (unified onto cooking_instruction_presets -> synced to POS)
// ---------------------------------------------------------------------------

const notePresetSchema = z.object({
  outletId: z.string().uuid(),
  label: z.string().trim().min(1, 'Suggestion text is required.').max(120),
});

export async function createNotePresetAction(
  input: z.infer<typeof notePresetSchema>,
): Promise<ActionResult> {
  const parsed = notePresetSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.menu.manage');

  const result = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
    const [existing] = await tx
      .select({ id: cookingInstructionPresets.id })
      .from(cookingInstructionPresets)
      .where(
        and(
          eq(cookingInstructionPresets.outletId, parsed.data.outletId),
          eq(cookingInstructionPresets.isActive, true),
          sql`lower(btrim(${cookingInstructionPresets.label})) = lower(btrim(${parsed.data.label}))`,
        ),
      )
      .limit(1);
    if (existing) {
      return { ok: false, error: 'This suggestion already exists.' };
    }

    const [maxRow] = await tx
      .select({ maxOrder: sql<number>`COALESCE(MAX(${cookingInstructionPresets.displayOrder}), 0)::int` })
      .from(cookingInstructionPresets)
      .where(
        and(
          eq(cookingInstructionPresets.outletId, parsed.data.outletId),
          eq(cookingInstructionPresets.isActive, true),
        ),
      );

    await tx.insert(cookingInstructionPresets).values({
      tenantId: ctx.tenantId,
      outletId: parsed.data.outletId,
      label: parsed.data.label,
      displayOrder: (maxRow?.maxOrder ?? 0) + 1,
    });
    // POS reads cooking_instruction_presets from settings_bundle.cooking_instructions.
    await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'settings_version', 'SETTINGS_UPDATED');
    return { ok: true, message: 'Suggestion added & synced to POS.' };
  });

  if (result.ok) revalidateMenu();
  return result;
}

export async function deleteNotePresetAction(
  outletId: string,
  presetId: string,
): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(outletId, 'web.menu.manage');
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(cookingInstructionPresets)
      .set({ isActive: false, updatedAt: new Date() })
      .where(
        and(
          eq(cookingInstructionPresets.id, presetId),
          eq(cookingInstructionPresets.outletId, outletId),
        ),
      );
    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'settings_version', 'SETTINGS_UPDATED');
  });
  revalidateMenu();
  return { ok: true, message: 'Suggestion removed.' };
}

// ---------------------------------------------------------------------------
// Multi-Menu & Order Types (sparse overrides for price & availability)
// ---------------------------------------------------------------------------

const channelOverrideSchema = z.object({
  outletId: z.string().uuid(),
  menuItemId: z.string().uuid(),
  menuItemVariationId: z.string().uuid().nullable().default(null),
  channelCode: z.string().trim().toUpperCase().pipe(orderChannelSchema).nullable(),
  sectionId: z.string().uuid().nullable(),
  /** Pass `null` to clear the price override and inherit base price. Omit to keep existing. */
  priceMinor: z.number().int().min(0).max(100_000_000).nullable().optional(),
  /** Omit to keep existing availability. */
  isVisible: z.boolean().optional(),
});

export async function upsertChannelOverrideAction(
  input: z.infer<typeof channelOverrideSchema>,
): Promise<ActionResult> {
  const parsed = channelOverrideSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  const { outletId, menuItemId, menuItemVariationId, channelCode, sectionId } = parsed.data;
  if (!channelCode && !sectionId) {
    return { ok: false, error: 'Either an order type or a dining area is required.' };
  }
  const { ctx } = await requireOutletPermission(outletId, 'web.menu.manage');

  const result = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
    const [item] = await tx
      .select({ id: menuItems.id })
      .from(menuItems)
      .where(and(eq(menuItems.id, menuItemId), eq(menuItems.outletId, outletId), eq(menuItems.isActive, true)))
      .limit(1);
    if (!item) return { ok: false, error: 'Dish not found.' };

    if (menuItemVariationId) {
      const [variation] = await tx
        .select({ id: menuItemVariations.id })
        .from(menuItemVariations)
        .where(
          and(
            eq(menuItemVariations.id, menuItemVariationId),
            eq(menuItemVariations.menuItemId, menuItemId),
            eq(menuItemVariations.outletId, outletId),
            eq(menuItemVariations.isActive, true),
          ),
        )
        .limit(1);
      if (!variation) return { ok: false, error: 'Variation not found.' };
    }

    if (sectionId) {
      const [sec] = await tx
        .select({ id: floorSections.id })
        .from(floorSections)
        .where(
          and(
            eq(floorSections.id, sectionId),
            eq(floorSections.outletId, outletId),
            eq(floorSections.isActive, true),
          ),
        )
        .limit(1);
      if (!sec) return { ok: false, error: 'Dining area not found.' };
    }

    const existing = await tx
      .select({
        id: menuItemPriceOverrides.id,
        priceMinor: menuItemPriceOverrides.priceMinor,
        isVisible: menuItemPriceOverrides.isVisible,
      })
      .from(menuItemPriceOverrides)
      .where(
        and(
          eq(menuItemPriceOverrides.outletId, outletId),
          eq(menuItemPriceOverrides.menuItemId, menuItemId),
          menuItemVariationId
            ? eq(menuItemPriceOverrides.menuItemVariationId, menuItemVariationId)
            : sql`${menuItemPriceOverrides.menuItemVariationId} IS NULL`,
          channelCode
            ? eq(menuItemPriceOverrides.channelCode, channelCode)
            : sql`${menuItemPriceOverrides.channelCode} IS NULL`,
          sectionId
            ? eq(menuItemPriceOverrides.sectionId, sectionId)
            : sql`${menuItemPriceOverrides.sectionId} IS NULL`,
        ),
      )
      .limit(1);

    const nextPrice =
      parsed.data.priceMinor !== undefined
        ? parsed.data.priceMinor
        : (existing[0]?.priceMinor ?? null);
    const nextVisible =
      parsed.data.isVisible !== undefined
        ? parsed.data.isVisible
        : (existing[0]?.isVisible ?? true);

    if (isNoOpOverride(nextPrice, nextVisible)) {
      if (existing[0]) {
        await tx
          .delete(menuItemPriceOverrides)
          .where(eq(menuItemPriceOverrides.id, existing[0].id));
      }
    } else if (existing[0]) {
      await tx
        .update(menuItemPriceOverrides)
        .set({
          priceMinor: nextPrice,
          isVisible: nextVisible,
          updatedAt: new Date(),
          version: sql`${menuItemPriceOverrides.version} + 1`,
        })
        .where(eq(menuItemPriceOverrides.id, existing[0].id));
    } else {
      await tx.insert(menuItemPriceOverrides).values({
        tenantId: ctx.tenantId,
        outletId,
        menuItemId,
        menuItemVariationId,
        channelCode,
        sectionId,
        priceMinor: nextPrice,
        isVisible: nextVisible,
      });
    }

    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'catalog_version', 'CATALOG_UPDATED');
    return { ok: true, message: 'Override saved.' };
  });

  if (result.ok) revalidateMenu();
  return result;
}

export async function clearChannelOverrideAction(
  outletId: string,
  overrideId: string,
): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(outletId, 'web.menu.manage');
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .delete(menuItemPriceOverrides)
      .where(
        and(
          eq(menuItemPriceOverrides.id, overrideId),
          eq(menuItemPriceOverrides.outletId, outletId),
        ),
      );
    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'catalog_version', 'CATALOG_UPDATED');
  });
  revalidateMenu();
  return { ok: true, message: 'Reset to base menu.' };
}

export async function clearAllScopeOverridesAction(
  outletId: string,
  channelCode: string | null,
  sectionId: string | null,
): Promise<ActionResult> {
  if (!channelCode && !sectionId) {
    return { ok: false, error: 'Either an order type or a dining area is required.' };
  }
  const { ctx } = await requireOutletPermission(outletId, 'web.menu.manage');
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .delete(menuItemPriceOverrides)
      .where(
        and(
          eq(menuItemPriceOverrides.outletId, outletId),
          channelCode
            ? eq(menuItemPriceOverrides.channelCode, channelCode.trim().toUpperCase())
            : sql`${menuItemPriceOverrides.channelCode} IS NULL`,
          sectionId
            ? eq(menuItemPriceOverrides.sectionId, sectionId)
            : sql`${menuItemPriceOverrides.sectionId} IS NULL`,
        ),
      );
    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'catalog_version', 'CATALOG_UPDATED');
  });
  revalidateMenu();
  return { ok: true, message: 'All overrides cleared for this menu.' };
}

export async function bulkApplyChannelMarkupAction(
  outletId: string,
  channelCode: string,
  markupPercent: number,
  roundingStepRupees = 0,
): Promise<ActionResult> {
  const parsedChannel = orderChannelSchema.safeParse(channelCode.trim().toUpperCase());
  if (!parsedChannel.success) {
    return { ok: false, error: 'Order type must be Dine-In, Takeaway, or Delivery.' };
  }
  const normalized = parsedChannel.data;
  if (!Number.isFinite(markupPercent) || markupPercent < -90 || markupPercent > 300) {
    return { ok: false, error: 'Markup percent must be between -90 and 300.' };
  }
  if (![0, 1, 5, 10].includes(roundingStepRupees)) {
    return { ok: false, error: 'Rounding step must be 0, 1, 5, or 10 rupees.' };
  }
  const { ctx } = await requireOutletPermission(outletId, 'web.menu.manage');

  await withTenantTx(ctx.tenantId, async (tx) => {
    const items = await tx
      .select({ id: menuItems.id, basePriceMinor: menuItems.basePriceMinor })
      .from(menuItems)
      .where(and(eq(menuItems.outletId, outletId), eq(menuItems.isActive, true)));

    const variations = await tx
      .select({
        id: menuItemVariations.id,
        menuItemId: menuItemVariations.menuItemId,
        priceMinor: menuItemVariations.priceMinor,
      })
      .from(menuItemVariations)
      .innerJoin(menuItems, eq(menuItems.id, menuItemVariations.menuItemId))
      .where(
        and(
          eq(menuItemVariations.outletId, outletId),
          eq(menuItemVariations.isActive, true),
          eq(menuItems.isActive, true),
        ),
      );

    const targets: Array<{ menuItemId: string; menuItemVariationId: string | null; baseMinor: number }> = [
      ...items.map((i) => ({
        menuItemId: i.id,
        menuItemVariationId: null,
        baseMinor: Number(i.basePriceMinor),
      })),
      ...variations.map((v) => ({
        menuItemId: v.menuItemId,
        menuItemVariationId: v.id,
        baseMinor: Number(v.priceMinor),
      })),
    ];

    for (const target of targets) {
      const computedPrice = roundPriceMinor(
        target.baseMinor * (1 + markupPercent / 100),
        roundingStepRupees,
      );
      const nextPrice = computedPrice === target.baseMinor ? null : computedPrice;

      const existing = await tx
        .select({ id: menuItemPriceOverrides.id, isVisible: menuItemPriceOverrides.isVisible })
        .from(menuItemPriceOverrides)
        .where(
          and(
            eq(menuItemPriceOverrides.outletId, outletId),
            eq(menuItemPriceOverrides.menuItemId, target.menuItemId),
            target.menuItemVariationId
              ? eq(menuItemPriceOverrides.menuItemVariationId, target.menuItemVariationId)
              : sql`${menuItemPriceOverrides.menuItemVariationId} IS NULL`,
            eq(menuItemPriceOverrides.channelCode, normalized),
            sql`${menuItemPriceOverrides.sectionId} IS NULL`,
          ),
        )
        .limit(1);

      const nextVisible = existing[0]?.isVisible ?? true;
      if (isNoOpOverride(nextPrice, nextVisible)) {
        if (existing[0]) {
          await tx
            .delete(menuItemPriceOverrides)
            .where(eq(menuItemPriceOverrides.id, existing[0].id));
        }
      } else if (existing[0]) {
        await tx
          .update(menuItemPriceOverrides)
          .set({
            priceMinor: nextPrice,
            updatedAt: new Date(),
            version: sql`${menuItemPriceOverrides.version} + 1`,
          })
          .where(eq(menuItemPriceOverrides.id, existing[0].id));
      } else {
        await tx.insert(menuItemPriceOverrides).values({
          tenantId: ctx.tenantId,
          outletId,
          menuItemId: target.menuItemId,
          menuItemVariationId: target.menuItemVariationId,
          channelCode: normalized,
          sectionId: null,
          priceMinor: nextPrice,
          isVisible: true,
        });
      }
    }

    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'catalog_version', 'CATALOG_UPDATED');
  });

  revalidateMenu();
  const roundingLabel = roundingStepRupees > 0 ? ` (rounded to ₹${roundingStepRupees})` : '';
  return {
    ok: true,
    message: `Applied ${markupPercent}% markup to ${ORDER_CHANNEL_LABELS[normalized]}${roundingLabel}.`,
  };
}

// ---------------------------------------------------------------------------
// Availability & Timers (Variations & Add-on Options)
// ---------------------------------------------------------------------------

export async function toggleVariationAvailabilityAction(
  outletId: string,
  variationId: string,
  isAvailable: boolean,
  autoTurnOnAt?: string | null,
): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(outletId, 'web.menu.manage');
  const turnOnAt = isAvailable ? null : parseAutoTurnOnAt(autoTurnOnAt);
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(menuItemVariations)
      .set({ isAvailable, autoTurnOnAt: turnOnAt, version: sql`${menuItemVariations.version} + 1` })
      .where(and(eq(menuItemVariations.id, variationId), eq(menuItemVariations.outletId, outletId)));
    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'catalog_version', 'CATALOG_UPDATED');
  });
  revalidateMenu();
  return { ok: true };
}

export async function toggleAddonOptionAvailabilityAction(
  outletId: string,
  optionId: string,
  isAvailable: boolean,
  autoTurnOnAt?: string | null,
): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(outletId, 'web.menu.manage');
  const turnOnAt = isAvailable ? null : parseAutoTurnOnAt(autoTurnOnAt);
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(addonOptions)
      .set({ isAvailable, autoTurnOnAt: turnOnAt, version: sql`${addonOptions.version} + 1` })
      .where(and(eq(addonOptions.id, optionId), eq(addonOptions.outletId, outletId)));
    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'catalog_version', 'CATALOG_UPDATED');
  });
  revalidateMenu();
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Reusable Variation Templates (Department + Name library)
// ---------------------------------------------------------------------------

const variationTemplateSchema = z.object({
  outletId: z.string().uuid(),
  department: z.string().trim().min(1, 'Department is required.').max(48).default('Portion'),
  name: z.string().trim().min(1, 'Variation name is required.').max(64),
});

export async function createVariationTemplateAction(
  input: z.infer<typeof variationTemplateSchema>,
): Promise<ActionResult & { id?: string }> {
  const parsed = variationTemplateSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  const { ctx } = await requireOutletPermission(parsed.data.outletId, 'web.menu.manage');

  try {
    const result = await withTenantTx(ctx.tenantId, async (tx) => {
      const [maxRow] = await tx
        .select({ maxOrder: sql<number>`COALESCE(MAX(${variationTemplates.displayOrder}), 0)::int` })
        .from(variationTemplates)
        .where(
          and(
            eq(variationTemplates.outletId, parsed.data.outletId),
            eq(variationTemplates.isActive, true),
            sql`lower(btrim(${variationTemplates.department})) = lower(btrim(${parsed.data.department}))`,
          ),
        );
      const [inserted] = await tx
        .insert(variationTemplates)
        .values({
          tenantId: ctx.tenantId,
          outletId: parsed.data.outletId,
          department: parsed.data.department,
          name: parsed.data.name,
          displayOrder: (maxRow?.maxOrder ?? 0) + 1,
        })
        .returning({ id: variationTemplates.id });
      await bumpCursorAndNotify(tx, ctx.tenantId, parsed.data.outletId, 'catalog_version', 'CATALOG_UPDATED');
      return { ok: true as const, message: 'Variation template added.', id: inserted?.id };
    });
    revalidateMenu();
    return result;
  } catch (err) {
    const dupMsg = getPgUniqueViolationMessage(err);
    if (dupMsg) return { ok: false, error: dupMsg };
    throw err;
  }
}

export async function deleteVariationTemplateAction(
  outletId: string,
  templateId: string,
): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(outletId, 'web.menu.manage');
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(menuItemVariations)
      .set({ templateId: null })
      .where(and(eq(menuItemVariations.outletId, outletId), eq(menuItemVariations.templateId, templateId)));
    await tx
      .update(variationTemplates)
      .set({ isActive: false, updatedAt: new Date(), version: sql`${variationTemplates.version} + 1` })
      .where(and(eq(variationTemplates.id, templateId), eq(variationTemplates.outletId, outletId)));
    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'catalog_version', 'CATALOG_UPDATED');
  });
  revalidateMenu();
  return { ok: true, message: 'Variation template removed.' };
}
