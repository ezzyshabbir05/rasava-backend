import { eq } from 'drizzle-orm';
import { outletSettings } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { PageHeader } from '@/components/shell/page-header';
import { BillingClient, type BillingSettingsView } from './billing-client';

export const metadata = { title: 'Billing Settings' };

export default async function BillingPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.settings.manage',
  );

  const row = await withTenantTx(ctx.tenantId, async (tx) => {
    const [res] = await tx
      .select({
        gstRegistrationType: outletSettings.gstRegistrationType,
        taxPricingMode: outletSettings.taxPricingMode,
        roundingMode: outletSettings.roundingMode,
        discountBase: outletSettings.discountBase,
        invoiceNumberTemplate: outletSettings.invoiceNumberTemplate,
        kotPrefix: outletSettings.kotPrefix,
        upiVpa: outletSettings.upiVpa,
        upiPayeeName: outletSettings.upiPayeeName,
        receiptHeader: outletSettings.receiptHeader,
        receiptFooter: outletSettings.receiptFooter,
        printUpiQr: outletSettings.printUpiQr,
        autoPrintKot: outletSettings.autoPrintKot,
        autoPrintBill: outletSettings.autoPrintBill,
        requireVoidReason: outletSettings.requireVoidReason,
      })
      .from(outletSettings)
      .where(eq(outletSettings.outletId, outlet.outletId))
      .limit(1);
    return res ?? null;
  });

  const initial: BillingSettingsView = {
    outletId: outlet.outletId,
    gstRegistrationType: (row?.gstRegistrationType ?? 'UNREGISTERED') as BillingSettingsView['gstRegistrationType'],
    taxPricingMode: (row?.taxPricingMode ?? 'EXCLUSIVE') as BillingSettingsView['taxPricingMode'],
    roundingMode: (row?.roundingMode ?? 'NEAREST_WHOLE') as BillingSettingsView['roundingMode'],
    discountBase: (row?.discountBase ?? 'PRE_TAX') as BillingSettingsView['discountBase'],
    invoiceNumberTemplate: row?.invoiceNumberTemplate ?? 'INV/{FY}/{SEQ:5}',
    kotPrefix: row?.kotPrefix ?? 'K',
    upiVpa: row?.upiVpa ?? '',
    upiPayeeName: row?.upiPayeeName ?? '',
    receiptHeader: row?.receiptHeader ?? '',
    receiptFooter: row?.receiptFooter ?? 'Thank you! Visit again.',
    printUpiQr: row?.printUpiQr ?? true,
    autoPrintKot: row?.autoPrintKot ?? true,
    autoPrintBill: row?.autoPrintBill ?? false,
    requireVoidReason: row?.requireVoidReason ?? true,
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Billing Settings"
        description="Configure GST mode, invoice format, UPI QR, and thermal printing."
      />
      <BillingClient initial={initial} />
    </div>
  );
}
