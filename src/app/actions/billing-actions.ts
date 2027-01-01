'use server';

import { revalidatePath } from 'next/cache';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { outletSettings } from '@/db/schema';
import { bumpCursorAndNotify, recordAudit, withTenantTx } from '@/db/rls';
import { requireOutletPermission } from '@/lib/authz';
import { isValidUpiVpa } from '@/lib/validators';
import {
  customChargeTemplateSchema,
  validateInvoiceTemplateRule46,
} from '@/lib/billing-validation';
import type { ActionResult } from './auth-actions';

const settingsSchema = z.object({
  outletId: z.string().uuid(),
  gstRegistrationType: z.enum(['REGULAR', 'COMPOSITION', 'UNREGISTERED']),
  specifiedPremises18pct: z.boolean().default(false),
  taxPricingMode: z.enum(['INCLUSIVE', 'EXCLUSIVE']),
  roundingMode: z.enum(['NEAREST_WHOLE', 'NONE']),
  discountBase: z.enum(['PRE_TAX', 'POST_TAX']),
  invoiceNumberTemplate: z.string().trim().min(4).max(24),
  kotPrefix: z.string().trim().min(1).max(8),
  kotDailyReset: z.boolean().default(true),
  kotCopies: z.number().int().min(1).max(2).default(1),
  kdsWarningMinutes: z.number().int().min(1).max(240).default(10),
  kdsOverdueMinutes: z.number().int().min(1).max(360).default(20),
  defaultCreditTermDays: z.number().int().min(0).max(365).default(7),
  blockOverdueCredit: z.boolean().default(false),
  upiVpa: z.string().trim().max(120).optional(),
  upiPayeeName: z.string().trim().max(100).optional(),
  receiptHeader: z.string().trim().max(240).default(''),
  receiptFooter: z.string().trim().max(240).default(''),
  printUpiQr: z.boolean(),
  autoPrintKot: z.boolean(),
  autoPrintBill: z.boolean(),
  receiptShowHsn: z.boolean().default(false),
  receiptShowBreakup: z.boolean().default(true),
  billCopies: z.number().int().min(1).max(3).default(1),
  kotShowGuestName: z.boolean().default(false),
  requireVoidReason: z.boolean(),
  customCharges: z.array(customChargeTemplateSchema).max(20).optional(),
}).superRefine((d, ctx) => {
  if (d.kdsOverdueMinutes < d.kdsWarningMinutes) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['kdsOverdueMinutes'],
      message: 'KDS overdue threshold must be greater than or equal to warning threshold.',
    });
  }
});

export async function updateBillingSettingsAction(
  input: z.infer<typeof settingsSchema>,
): Promise<ActionResult> {
  const parsed = settingsSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid billing settings.' };
  }
  const d = parsed.data;
  const tplErr = validateInvoiceTemplateRule46(d.invoiceNumberTemplate, 16);
  if (tplErr) {
    return { ok: false, error: tplErr };
  }
  if (d.upiVpa && !isValidUpiVpa(d.upiVpa)) {
    return { ok: false, error: 'Enter a valid UPI ID (e.g. name@bank).' };
  }
  const { ctx, outlet } = await requireOutletPermission(d.outletId, 'web.settings.manage');

  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(outletSettings)
      .set({
        gstRegistrationType: d.gstRegistrationType,
        specifiedPremises18pct: d.specifiedPremises18pct,
        taxPricingMode: d.taxPricingMode,
        roundingMode: d.roundingMode,
        discountBase: d.discountBase,
        invoiceNumberTemplate: d.invoiceNumberTemplate,
        kotPrefix: d.kotPrefix,
        kotDailyReset: d.kotDailyReset,
        kotCopies: d.kotCopies,
        kdsWarningMinutes: d.kdsWarningMinutes,
        kdsOverdueMinutes: d.kdsOverdueMinutes,
        defaultCreditTermDays: d.defaultCreditTermDays,
        blockOverdueCredit: d.blockOverdueCredit,
        upiVpa: d.upiVpa || null,
        upiPayeeName: d.upiPayeeName || null,
        receiptHeader: d.receiptHeader,
        receiptFooter: d.receiptFooter,
        printUpiQr: d.printUpiQr,
        autoPrintKot: d.autoPrintKot,
        autoPrintBill: d.autoPrintBill,
        receiptShowHsn: d.receiptShowHsn,
        receiptShowBreakup: d.receiptShowBreakup,
        billCopies: d.billCopies,
        kotShowGuestName: d.kotShowGuestName,
        requireVoidReason: d.requireVoidReason,
        ...(d.customCharges !== undefined ? { customCharges: d.customCharges } : {}),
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
