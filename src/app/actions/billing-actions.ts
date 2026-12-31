'use server';

import { revalidatePath } from 'next/cache';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { outletSettings } from '@/db/schema';
import { bumpCursorAndNotify, recordAudit, withTenantTx } from '@/db/rls';
import { requireOutletPermission } from '@/lib/authz';
import { isValidUpiVpa } from '@/lib/validators';
import type { ActionResult } from './auth-actions';

const settingsSchema = z.object({
  outletId: z.string().uuid(),
  gstRegistrationType: z.enum(['REGULAR', 'COMPOSITION', 'UNREGISTERED']),
  taxPricingMode: z.enum(['INCLUSIVE', 'EXCLUSIVE']),
  roundingMode: z.enum(['NEAREST_WHOLE', 'NONE']),
  discountBase: z.enum(['PRE_TAX', 'POST_TAX']),
  invoiceNumberTemplate: z.string().trim().min(4).max(24),
  kotPrefix: z.string().trim().min(1).max(8),
  upiVpa: z.string().trim().optional(),
  upiPayeeName: z.string().trim().optional(),
  receiptHeader: z.string().trim().max(240).default(''),
  receiptFooter: z.string().trim().max(240).default(''),
  printUpiQr: z.boolean(),
  autoPrintKot: z.boolean(),
  autoPrintBill: z.boolean(),
  requireVoidReason: z.boolean(),
});

export async function updateBillingSettingsAction(
  input: z.infer<typeof settingsSchema>,
): Promise<ActionResult> {
  const parsed = settingsSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid billing settings.' };
  }
  const d = parsed.data;
  if (d.upiVpa && !isValidUpiVpa(d.upiVpa)) {
    return { ok: false, error: 'Enter a valid UPI ID (e.g. name@bank).' };
  }
  const { ctx, outlet } = await requireOutletPermission(d.outletId, 'web.settings.manage');

  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(outletSettings)
      .set({
        gstRegistrationType: d.gstRegistrationType,
        taxPricingMode: d.taxPricingMode,
        roundingMode: d.roundingMode,
        discountBase: d.discountBase,
        invoiceNumberTemplate: d.invoiceNumberTemplate,
        kotPrefix: d.kotPrefix,
        upiVpa: d.upiVpa || null,
        upiPayeeName: d.upiPayeeName || null,
        receiptHeader: d.receiptHeader,
        receiptFooter: d.receiptFooter,
        printUpiQr: d.printUpiQr,
        autoPrintKot: d.autoPrintKot,
        autoPrintBill: d.autoPrintBill,
        requireVoidReason: d.requireVoidReason,
        version: sql`${outletSettings.version} + 1`,
      })
      .where(eq(outletSettings.outletId, d.outletId));

    await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'settings_version', 'SETTINGS_UPDATED');
    await recordAudit(tx, {
      tenantId: ctx.tenantId,
      outletId: d.outletId,
      actorUserId: ctx.userId,
      actorRole: outlet.title,
      action: 'OUTLET_SETTINGS_UPDATE',
      entityType: 'outlet_settings',
      entityId: d.outletId,
      metadata: { gstRegistrationType: d.gstRegistrationType },
    });
  });

  revalidatePath('/billing');
  return { ok: true, message: 'Billing settings saved & synced to POS.' };
}
