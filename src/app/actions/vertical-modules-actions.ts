'use server';

import { revalidatePath } from 'next/cache';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { happyHourRules, virtualBrands } from '@/db/schema';
import { bumpCursorAndNotify, withTenantTx } from '@/db/rls';
import { requireOutletPermission } from '@/lib/authz';
import { generateUuidV7 } from '@/lib/station/crypto';
import type { ActionResult } from './auth-actions';

const virtualBrandSchema = z.object({
  outletId: z.string().uuid(),
  code: z.string().trim().min(2).max(24),
  name: z.string().trim().min(1).max(64),
  channelCodes: z.array(z.string().trim().toUpperCase()).default(['DELIVERY', 'TAKEAWAY']),
  accentLabel: z.string().trim().max(24).default(''),
});

export async function upsertVirtualBrandAction(
  input: z.infer<typeof virtualBrandSchema>,
): Promise<ActionResult> {
  const parsed = virtualBrandSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid virtual brand.' };
  }
  const d = parsed.data;
  const code = d.code.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  const { ctx } = await requireOutletPermission(d.outletId, 'web.settings.manage');

  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .insert(virtualBrands)
      .values({
        id: generateUuidV7(),
        tenantId: ctx.tenantId,
        outletId: d.outletId,
        code,
        name: d.name,
        channelCodes: d.channelCodes,
        accentLabel: d.accentLabel,
        displayOrder: 1,
        isActive: true,
      })
      .onConflictDoUpdate({
        target: [virtualBrands.outletId, virtualBrands.code],
        set: {
          name: d.name,
          channelCodes: d.channelCodes,
          accentLabel: d.accentLabel,
          isActive: true,
          version: sql`${virtualBrands.version} + 1`,
          updatedAt: sql`now()`,
        },
      });
    await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'settings_version', 'SETTINGS_UPDATED');
  });

  revalidatePath('/settings/outlet');
  return { ok: true, message: `Saved virtual brand "${d.name}".` };
}

export async function toggleVirtualBrandAction(
  outletId: string,
  brandId: string,
  isActive: boolean,
): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(outletId, 'web.settings.manage');
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(virtualBrands)
      .set({ isActive, version: sql`${virtualBrands.version} + 1`, updatedAt: sql`now()` })
      .where(and(eq(virtualBrands.id, brandId), eq(virtualBrands.outletId, outletId)));
    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'settings_version', 'SETTINGS_UPDATED');
  });
  revalidatePath('/settings/outlet');
  return { ok: true };
}

const HH_MM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const happyHourSchema = z.object({
  outletId: z.string().uuid(),
  name: z.string().trim().min(1).max(64),
  daysOfWeek: z.array(z.number().int().min(1).max(7)).min(1),
  startTime: z.string().regex(HH_MM_RE, 'Start time must be HH:MM (24h).'),
  endTime: z.string().regex(HH_MM_RE, 'End time must be HH:MM (24h).'),
  discountBps: z.number().int().min(1).max(9000),
  channelCodes: z.array(z.string().trim().toUpperCase()).default([]),
});

export async function createHappyHourRuleAction(
  input: z.infer<typeof happyHourSchema>,
): Promise<ActionResult> {
  const parsed = happyHourSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid happy hour rule.' };
  }
  const d = parsed.data;
  const { ctx } = await requireOutletPermission(d.outletId, 'web.settings.manage');

  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx.insert(happyHourRules).values({
      id: generateUuidV7(),
      tenantId: ctx.tenantId,
      outletId: d.outletId,
      name: d.name,
      daysOfWeek: d.daysOfWeek,
      startTime: d.startTime,
      endTime: d.endTime,
      discountBps: d.discountBps,
      categoryIds: [],
      channelCodes: d.channelCodes,
      isActive: true,
    });
    await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'settings_version', 'SETTINGS_UPDATED');
  });

  revalidatePath('/settings/outlet');
  return { ok: true, message: `Added Happy Hour rule "${d.name}".` };
}

export async function toggleHappyHourRuleAction(
  outletId: string,
  ruleId: string,
  isActive: boolean,
): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(outletId, 'web.settings.manage');
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(happyHourRules)
      .set({ isActive, version: sql`${happyHourRules.version} + 1`, updatedAt: sql`now()` })
      .where(and(eq(happyHourRules.id, ruleId), eq(happyHourRules.outletId, outletId)));
    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'settings_version', 'SETTINGS_UPDATED');
  });
  revalidatePath('/settings/outlet');
  return { ok: true };
}
