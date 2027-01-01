'use server';

import { revalidatePath } from 'next/cache';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  kitchenStations,
  orderChannels,
  outletOrderChannels,
  outlets,
  outletSettings,
  terminalProfiles,
} from '@/db/schema';
import { bumpCursorAndNotify, recordAudit, withTenantTx } from '@/db/rls';
import { requireOutletPermission } from '@/lib/authz';
import {
  CHANNEL_TEMPLATES,
  getArchetypePreset,
  operationalConfigSchema,
  OUTLET_TYPE_CODES,
} from '@/lib/outlet-capabilities';
import { generateUuidV7 } from '@/lib/station/crypto';
import type { ActionResult } from './auth-actions';

const applyArchetypeSchema = z.object({
  outletId: z.string().uuid(),
  outletType: z.enum(OUTLET_TYPE_CODES),
  applyChannelPreset: z.boolean().default(true),
  applyStationsPreset: z.boolean().default(false),
  applySettingsDefaults: z.boolean().default(true),
});

/**
 * Non-destructive preset application: updates outlet archetype label, operational_config,
 * and optionally seeds missing channels/stations. Never deletes menus, tables, or invoices.
 */
export async function applyArchetypePresetAction(
  input: z.infer<typeof applyArchetypeSchema>,
): Promise<ActionResult> {
  const parsed = applyArchetypeSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid preset request.' };
  }
  const d = parsed.data;
  const preset = getArchetypePreset(d.outletType);
  const { ctx, outlet } = await requireOutletPermission(d.outletId, 'web.settings.manage');

  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(outlets)
      .set({
        outletType: d.outletType,
        ...(d.applySettingsDefaults ? { dayCutoffHour: preset.settingsDefaults.dayCutoffHour } : {}),
        updatedAt: sql`now()`,
      })
      .where(and(eq(outlets.id, d.outletId), eq(outlets.tenantId, ctx.tenantId)));

    await tx
      .update(outletSettings)
      .set({
        operationalConfig: preset.config,
        ...(d.applySettingsDefaults
          ? {
              taxPricingMode: preset.settingsDefaults.taxPricingMode,
              autoPrintBill: preset.settingsDefaults.autoPrintBill,
              autoPrintKot: preset.settingsDefaults.autoPrintKot,
              inventoryMode: preset.settingsDefaults.inventoryMode,
              autoUnavailableOnZeroStock: preset.settingsDefaults.autoUnavailableOnZeroStock,
              kdsWarningMinutes: preset.settingsDefaults.kdsWarningMinutes,
              kdsOverdueMinutes: preset.settingsDefaults.kdsOverdueMinutes,
              receiptShowHsn: preset.settingsDefaults.receiptShowHsn,
            }
          : {}),
        version: sql`${outletSettings.version} + 1`,
      })
      .where(eq(outletSettings.outletId, d.outletId));

    if (d.applyChannelPreset) {
      for (const code of Object.keys(CHANNEL_TEMPLATES)) {
        const tpl = CHANNEL_TEMPLATES[code]!;
        const shouldEnable = preset.enabledChannels.includes(code);
        if (shouldEnable) {
          await tx
            .insert(orderChannels)
            .values({
              id: generateUuidV7(),
              tenantId: ctx.tenantId,
              code: tpl.code,
              label: tpl.label,
              requiresTable: tpl.requiresTable,
              requiresAddress: tpl.requiresAddress,
              requiresPhone: tpl.requiresPhone,
              requiresRider: tpl.requiresRider,
              paymentTimingOverride: tpl.paymentTimingOverride,
              kitchenHandlingHint: tpl.kitchenHandlingHint,
              taxSupplyType: tpl.taxSupplyType,
              autoApplyPackingCharges: tpl.autoApplyPackingCharges,
              channelShortPrefix: tpl.channelShortPrefix,
              allowDiscounts: tpl.allowDiscounts,
              displayOrder: tpl.displayOrder,
            })
            .onConflictDoNothing({ target: [orderChannels.tenantId, orderChannels.code] });
        }

        const existingTenantCh = await tx
          .select({ code: orderChannels.code })
          .from(orderChannels)
          .where(and(eq(orderChannels.tenantId, ctx.tenantId), eq(orderChannels.code, code)))
          .limit(1);
        if (existingTenantCh.length > 0) {
          await tx
            .insert(outletOrderChannels)
            .values({
              outletId: d.outletId,
              orderChannelCode: code,
              tenantId: ctx.tenantId,
              isEnabled: shouldEnable,
              displayOrder: tpl.displayOrder,
            })
            .onConflictDoUpdate({
              target: [outletOrderChannels.outletId, outletOrderChannels.orderChannelCode],
              set: { isEnabled: shouldEnable, updatedAt: sql`now()` },
            });
        }
      }
    }

    if (d.applyStationsPreset) {
      for (const [idx, st] of preset.stations.entries()) {
        await tx
          .insert(kitchenStations)
          .values({
            id: generateUuidV7(),
            tenantId: ctx.tenantId,
            outletId: d.outletId,
            code: st.code,
            name: st.name,
            displayOrder: idx + 1,
          })
          .onConflictDoNothing({ target: [kitchenStations.outletId, kitchenStations.code] });
      }
    }

    await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'settings_version', 'SETTINGS_UPDATED');
    await recordAudit(tx, {
      tenantId: ctx.tenantId,
      outletId: d.outletId,
      actorUserId: ctx.userId,
      actorRole: outlet.title,
      action: 'OUTLET_ARCHETYPE_APPLY',
      entityType: 'outlet_settings',
      entityId: d.outletId,
      metadata: { outletType: d.outletType },
    });
  });

  revalidatePath('/', 'layout');
  revalidatePath('/settings/outlet');
  revalidatePath('/billing');
  revalidatePath('/menu/channels');
  return { ok: true, message: `Applied "${preset.label}" profile & synced to POS.` };
}

const updateConfigSchema = z.object({
  outletId: z.string().uuid(),
  dayCutoffHour: z.number().int().min(0).max(12),
  operationalConfig: operationalConfigSchema,
});

export async function updateOperationalConfigAction(
  input: z.infer<typeof updateConfigSchema>,
): Promise<ActionResult> {
  const parsed = updateConfigSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid outlet configuration.' };
  }
  const d = parsed.data;
  const { ctx, outlet } = await requireOutletPermission(d.outletId, 'web.settings.manage');

  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(outlets)
      .set({ dayCutoffHour: d.dayCutoffHour, updatedAt: sql`now()` })
      .where(and(eq(outlets.id, d.outletId), eq(outlets.tenantId, ctx.tenantId)));

    await tx
      .update(outletSettings)
      .set({
        operationalConfig: d.operationalConfig,
        version: sql`${outletSettings.version} + 1`,
      })
      .where(eq(outletSettings.outletId, d.outletId));

    await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'settings_version', 'SETTINGS_UPDATED');
    await recordAudit(tx, {
      tenantId: ctx.tenantId,
      outletId: d.outletId,
      actorUserId: ctx.userId,
      actorRole: outlet.title,
      action: 'OUTLET_CAPABILITIES_UPDATE',
      entityType: 'outlet_settings',
      entityId: d.outletId,
      metadata: {
        defaultPosMode: d.operationalConfig.service.defaultPosMode,
        paymentTiming: d.operationalConfig.service.paymentTiming,
        tableManagementMode: d.operationalConfig.service.tableManagementMode,
      },
    });
  });

  revalidatePath('/', 'layout');
  revalidatePath('/settings/outlet');
  return { ok: true, message: 'Outlet workflow settings saved & synced to POS.' };
}

const updateChannelSchema = z.object({
  outletId: z.string().uuid(),
  channelCode: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,31}$/, 'Invalid channel code.'),
  isEnabled: z.boolean(),
  displayLabel: z.string().trim().max(32).nullable(),
  paymentTimingOverride: z.enum(['INHERIT', 'PAY_FIRST', 'PAY_LATER']).nullable(),
  autoApplyPackingCharges: z.boolean().nullable(),
  allowDiscounts: z.boolean().nullable(),
});

export async function updateOutletChannelAction(
  input: z.infer<typeof updateChannelSchema>,
): Promise<ActionResult> {
  const parsed = updateChannelSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid channel update.' };
  }
  const d = parsed.data;
  const code = d.channelCode.toUpperCase();
  const { ctx } = await requireOutletPermission(d.outletId, 'web.settings.manage');

  const res = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
    const tpl = CHANNEL_TEMPLATES[code];
    if (tpl) {
      await tx
        .insert(orderChannels)
        .values({
          id: generateUuidV7(),
          tenantId: ctx.tenantId,
          code: tpl.code,
          label: tpl.label,
          requiresTable: tpl.requiresTable,
          requiresAddress: tpl.requiresAddress,
          requiresPhone: tpl.requiresPhone,
          requiresRider: tpl.requiresRider,
          paymentTimingOverride: tpl.paymentTimingOverride,
          kitchenHandlingHint: tpl.kitchenHandlingHint,
          taxSupplyType: tpl.taxSupplyType,
          autoApplyPackingCharges: tpl.autoApplyPackingCharges,
          channelShortPrefix: tpl.channelShortPrefix,
          allowDiscounts: tpl.allowDiscounts,
          displayOrder: tpl.displayOrder,
        })
        .onConflictDoNothing({ target: [orderChannels.tenantId, orderChannels.code] });
    } else {
      const [exists] = await tx
        .select({ code: orderChannels.code })
        .from(orderChannels)
        .where(and(eq(orderChannels.tenantId, ctx.tenantId), eq(orderChannels.code, code)))
        .limit(1);
      if (!exists) {
        return { ok: false, error: `Unknown order channel "${code}".` };
      }
    }

    await tx
      .insert(outletOrderChannels)
      .values({
        outletId: d.outletId,
        orderChannelCode: code,
        tenantId: ctx.tenantId,
        isEnabled: d.isEnabled,
        displayLabel: d.displayLabel || null,
        paymentTimingOverride: d.paymentTimingOverride,
        autoApplyPackingCharges: d.autoApplyPackingCharges,
        allowDiscounts: d.allowDiscounts,
        displayOrder: tpl?.displayOrder ?? 10,
      })
      .onConflictDoUpdate({
        target: [outletOrderChannels.outletId, outletOrderChannels.orderChannelCode],
        set: {
          isEnabled: d.isEnabled,
          displayLabel: d.displayLabel || null,
          paymentTimingOverride: d.paymentTimingOverride,
          autoApplyPackingCharges: d.autoApplyPackingCharges,
          allowDiscounts: d.allowDiscounts,
          updatedAt: sql`now()`,
        },
      });

    await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'settings_version', 'SETTINGS_UPDATED');
    return { ok: true, message: `Updated ${code} channel & synced to POS.` };
  });

  if (res.ok) {
    revalidatePath('/settings/outlet');
    revalidatePath('/menu/channels');
  }
  return res;
}

const terminalProfileSchema = z.object({
  id: z.string().uuid().optional(),
  outletId: z.string().uuid(),
  code: z.string().trim().min(2).max(32),
  name: z.string().trim().min(1).max(64),
  defaultPosMode: z.enum(['TABLES', 'QUICK_ORDER', 'ACTIVE_CHECKS', 'TOKEN_QUEUE', 'DELIVERY_HUB']).nullable(),
  defaultChannelCode: z.string().trim().max(32).nullable(),
  allowedRoutes: z.array(z.string().trim()).max(12).default([]),
  allowedStationCodes: z.array(z.string().trim()).max(16).default([]),
  posDensity: z.enum(['COMPACT_GRID', 'STANDARD', 'VISUAL_CARDS']).nullable(),
  isDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
});

export async function upsertTerminalProfileAction(
  input: z.infer<typeof terminalProfileSchema>,
): Promise<ActionResult> {
  const parsed = terminalProfileSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid terminal profile.' };
  }
  const d = parsed.data;
  if (d.isDefault && !d.isActive) {
    return { ok: false, error: 'An inactive terminal profile cannot be set as default.' };
  }
  const code = d.code.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  const { ctx } = await requireOutletPermission(d.outletId, 'web.settings.manage');

  try {
    const res = await withTenantTx(ctx.tenantId, async (tx): Promise<ActionResult> => {
      if (d.id) {
        const [exists] = await tx
          .select({ id: terminalProfiles.id })
          .from(terminalProfiles)
          .where(and(eq(terminalProfiles.id, d.id), eq(terminalProfiles.outletId, d.outletId)))
          .limit(1);
        if (!exists) return { ok: false, error: 'Terminal profile not found.' };
      }
      if (d.isDefault) {
        await tx
          .update(terminalProfiles)
          .set({ isDefault: false, version: sql`${terminalProfiles.version} + 1`, updatedAt: sql`now()` })
          .where(and(eq(terminalProfiles.outletId, d.outletId), eq(terminalProfiles.isDefault, true)));
      }
      if (d.id) {
        await tx
          .update(terminalProfiles)
          .set({
            code,
            name: d.name,
            defaultPosMode: d.defaultPosMode,
            defaultChannelCode: d.defaultChannelCode || null,
            allowedRoutes: d.allowedRoutes,
            allowedStationCodes: d.allowedStationCodes,
            posDensity: d.posDensity,
            isDefault: d.isDefault,
            isActive: d.isActive,
            version: sql`${terminalProfiles.version} + 1`,
            updatedAt: sql`now()`,
          })
          .where(and(eq(terminalProfiles.id, d.id), eq(terminalProfiles.outletId, d.outletId)));
      } else {
        await tx
          .insert(terminalProfiles)
          .values({
            id: generateUuidV7(),
            tenantId: ctx.tenantId,
            outletId: d.outletId,
            code,
            name: d.name,
            defaultPosMode: d.defaultPosMode,
            defaultChannelCode: d.defaultChannelCode || null,
            allowedRoutes: d.allowedRoutes,
            allowedStationCodes: d.allowedStationCodes,
            posDensity: d.posDensity,
            isDefault: d.isDefault,
            isActive: d.isActive,
          })
          .onConflictDoUpdate({
            target: [terminalProfiles.outletId, terminalProfiles.code],
            set: {
              name: d.name,
              defaultPosMode: d.defaultPosMode,
              defaultChannelCode: d.defaultChannelCode || null,
              allowedRoutes: d.allowedRoutes,
              allowedStationCodes: d.allowedStationCodes,
              posDensity: d.posDensity,
              isDefault: d.isDefault,
              isActive: d.isActive,
              version: sql`${terminalProfiles.version} + 1`,
              updatedAt: sql`now()`,
            },
          });
      }
      await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'settings_version', 'SETTINGS_UPDATED');
      return { ok: true, message: `Saved terminal profile "${d.name}".` };
    });
    if (res.ok) revalidatePath('/settings/outlet');
    return res;
  } catch (err) {
    const pgCode = (err as { code?: string; cause?: { code?: string } })?.code ??
      (err as { cause?: { code?: string } })?.cause?.code;
    if (pgCode === '23505') {
      return { ok: false, error: `A terminal profile with code "${code}" already exists.` };
    }
    throw err;
  }
}
