'use server';

import { revalidatePath } from 'next/cache';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { outlets, outletSettings } from '@/db/schema';
import { bumpCursorAndNotify, recordAudit, withTenantTx } from '@/db/rls';
import { requireOutletPermission } from '@/lib/authz';
import {
  inventoryConfigSchema,
  OWNERSHIP_PRESETS,
  OWNERSHIP_TYPES,
  resolveInventoryConfig,
} from '@/lib/inventory-settings';
import type { ActionResult } from './auth-actions';

const updateInventorySettingsSchema = z.object({
  outletId: z.string().uuid(),
  inventoryMode: z.enum(['DISABLED', 'SIMPLE_STOCK', 'TRACKED']),
  inventoryDeductionMode: z.enum(['ON_SALE_ASYNC', 'EOD_THEORETICAL', 'MANUAL_AUDIT_ONLY']),
  autoUnavailableOnZeroStock: z.boolean(),
  inventoryAllowNegativeStock: z.boolean(),
  inventoryBlindCount: z.boolean(),
  inventoryDefaultStorageAreas: z.array(z.string().trim().min(1).max(40)).min(1).max(20),
  priceAlertThresholdBps: z.number().int().min(0).max(10_000),
  config: inventoryConfigSchema,
});

export async function updateInventorySettingsAction(
  input: z.infer<typeof updateInventorySettingsSchema>,
): Promise<ActionResult> {
  const parsed = updateInventorySettingsSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid inventory settings.' };
  }
  const d = parsed.data;
  const { ctx, outlet } = await requireOutletPermission(d.outletId, 'web.settings.manage');

  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(outletSettings)
      .set({
        inventoryMode: d.inventoryMode,
        inventoryDeductionMode: d.inventoryDeductionMode,
        autoUnavailableOnZeroStock: d.autoUnavailableOnZeroStock,
        inventoryAllowNegativeStock: d.inventoryAllowNegativeStock,
        inventoryBlindCount: d.inventoryBlindCount,
        inventoryDefaultStorageAreas: d.inventoryDefaultStorageAreas,
        priceAlertThresholdBps: d.priceAlertThresholdBps,
        inventoryConfig: d.config,
        version: sql`${outletSettings.version} + 1`,
      })
      .where(eq(outletSettings.outletId, d.outletId));

    await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'settings_version', 'SETTINGS_UPDATED');
    await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'inventory_version', 'INVENTORY_UPDATED');
    await recordAudit(tx, {
      tenantId: ctx.tenantId,
      outletId: d.outletId,
      actorUserId: ctx.userId,
      actorRole: outlet.title,
      action: 'INVENTORY_SETTINGS_UPDATE',
      entityType: 'outlet_settings',
      entityId: d.outletId,
      metadata: {
        inventoryMode: d.inventoryMode,
        inventoryDeductionMode: d.inventoryDeductionMode,
        costingMethod: d.config.costingMethod,
        freezeTransactionsBeforeDate: d.config.freezeTransactionsBeforeDate,
      },
    });
  });

  revalidatePath('/inventory/settings');
  revalidatePath('/billing');
  revalidatePath('/', 'layout');
  return { ok: true, message: 'Inventory settings saved & synced to POS.' };
}

const updateOwnershipSchema = z.object({
  outletId: z.string().uuid(),
  ownershipType: z.enum(OWNERSHIP_TYPES),
  applyRecommendedDefaults: z.boolean().default(false),
});

export async function updateOutletOwnershipAction(
  input: z.infer<typeof updateOwnershipSchema>,
): Promise<ActionResult> {
  const parsed = updateOwnershipSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid ownership type.' };
  }
  const d = parsed.data;
  const preset = OWNERSHIP_PRESETS[d.ownershipType];
  const { ctx, outlet } = await requireOutletPermission(d.outletId, 'web.settings.manage');

  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(outlets)
      .set({ ownershipType: d.ownershipType, updatedAt: sql`now()` })
      .where(and(eq(outlets.id, d.outletId), eq(outlets.tenantId, ctx.tenantId)));

    if (d.applyRecommendedDefaults) {
      const [existing] = await tx
        .select({ inventoryConfig: outletSettings.inventoryConfig })
        .from(outletSettings)
        .where(eq(outletSettings.outletId, d.outletId))
        .limit(1);
      const merged = resolveInventoryConfig({
        ...resolveInventoryConfig(existing?.inventoryConfig),
        ...preset.recommendedConfig,
      });
      await tx
        .update(outletSettings)
        .set({ inventoryConfig: merged, version: sql`${outletSettings.version} + 1` })
        .where(eq(outletSettings.outletId, d.outletId));
    }

    await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'settings_version', 'SETTINGS_UPDATED');
    await recordAudit(tx, {
      tenantId: ctx.tenantId,
      outletId: d.outletId,
      actorUserId: ctx.userId,
      actorRole: outlet.title,
      action: 'OUTLET_OWNERSHIP_UPDATE',
      entityType: 'outlets',
      entityId: d.outletId,
      metadata: {
        ownershipType: d.ownershipType,
        applyRecommendedDefaults: d.applyRecommendedDefaults,
      },
    });
  });

  revalidatePath('/settings/outlet');
  revalidatePath('/inventory/settings');
  revalidatePath('/', 'layout');
  return {
    ok: true,
    message: d.applyRecommendedDefaults
      ? `Ownership set to ${preset.shortLabel} with recommended inventory defaults applied.`
      : `Ownership set to ${preset.shortLabel}.`,
  };
}
