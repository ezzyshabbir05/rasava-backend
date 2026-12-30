'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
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
    return { ok: false, error: 'Enter a valid UPI ID (e.g. restaurant@okhdfcbank).' };
  }
  const { ctx, outlet } = await requireOutletPermission(d.outletId, 'web.settings.manage');

  await withTenantTx(ctx.tenantId, async (client) => {
    await client.query(
      `UPDATE outlet_settings SET
         gst_registration_type = $2,
         tax_pricing_mode = $3,
         rounding_mode = $4,
         discount_base = $5,
         invoice_number_template = $6,
         kot_prefix = $7,
         upi_vpa = $8,
         upi_payee_name = $9,
         receipt_header = $10,
         receipt_footer = $11,
         print_upi_qr = $12,
         auto_print_kot = $13,
         auto_print_bill = $14,
         require_void_reason = $15,
         version = version + 1
       WHERE outlet_id = $1`,
      [
        d.outletId,
        d.gstRegistrationType,
        d.taxPricingMode,
        d.roundingMode,
        d.discountBase,
        d.invoiceNumberTemplate,
        d.kotPrefix,
        d.upiVpa || null,
        d.upiPayeeName || null,
        d.receiptHeader,
        d.receiptFooter,
        d.printUpiQr,
        d.autoPrintKot,
        d.autoPrintBill,
        d.requireVoidReason,
      ],
    );
    await bumpCursorAndNotify(client, ctx.tenantId, d.outletId, 'settings_version', 'SETTINGS_UPDATED');
    await recordAudit(client, {
      tenantId: ctx.tenantId,
      outletId: d.outletId,
      actorUserId: ctx.userId,
      actorRole: outlet.roleName,
      action: 'OUTLET_SETTINGS_UPDATE',
      entityType: 'outlet_settings',
      entityId: d.outletId,
      metadata: { gstRegistrationType: d.gstRegistrationType },
    });
  });

  revalidatePath('/billing');
  return { ok: true, message: 'Billing settings saved & synced to POS.' };
}
