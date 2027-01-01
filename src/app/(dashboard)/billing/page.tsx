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
        specifiedPremises18pct: outletSettings.specifiedPremises18pct,
        taxPricingMode: outletSettings.taxPricingMode,
        roundingMode: outletSettings.roundingMode,
        discountBase: outletSettings.discountBase,
        invoiceNumberTemplate: outletSettings.invoiceNumberTemplate,
        kotPrefix: outletSettings.kotPrefix,
        kotDailyReset: outletSettings.kotDailyReset,
        kotCopies: outletSettings.kotCopies,
        kdsWarningMinutes: outletSettings.kdsWarningMinutes,
        kdsOverdueMinutes: outletSettings.kdsOverdueMinutes,
        defaultCreditTermDays: outletSettings.defaultCreditTermDays,
        blockOverdueCredit: outletSettings.blockOverdueCredit,
        upiVpa: outletSettings.upiVpa,
        upiPayeeName: outletSettings.upiPayeeName,
        receiptHeader: outletSettings.receiptHeader,
        receiptFooter: outletSettings.receiptFooter,
        printUpiQr: outletSettings.printUpiQr,
        autoPrintKot: outletSettings.autoPrintKot,
        autoPrintBill: outletSettings.autoPrintBill,
        receiptShowHsn: outletSettings.receiptShowHsn,
        receiptShowBreakup: outletSettings.receiptShowBreakup,
        billCopies: outletSettings.billCopies,
        kotShowGuestName: outletSettings.kotShowGuestName,
        requireVoidReason: outletSettings.requireVoidReason,
        inventoryMode: outletSettings.inventoryMode,
        inventoryDeductionMode: outletSettings.inventoryDeductionMode,
        autoUnavailableOnZeroStock: outletSettings.autoUnavailableOnZeroStock,
        inventoryBlindCount: outletSettings.inventoryBlindCount,
        inventoryAllowNegativeStock: outletSettings.inventoryAllowNegativeStock,
        customCharges: outletSettings.customCharges,
      })
      .from(outletSettings)
      .where(eq(outletSettings.outletId, outlet.outletId))
      .limit(1);
    return res ?? null;
  });

  const initial: BillingSettingsView = {
    outletId: outlet.outletId,
    gstRegistrationType: (row?.gstRegistrationType ?? 'UNREGISTERED') as BillingSettingsView['gstRegistrationType'],
    specifiedPremises18pct: row?.specifiedPremises18pct ?? false,
    taxPricingMode: (row?.taxPricingMode ?? 'EXCLUSIVE') as BillingSettingsView['taxPricingMode'],
    roundingMode: (row?.roundingMode ?? 'NEAREST_WHOLE') as BillingSettingsView['roundingMode'],
    discountBase: (row?.discountBase ?? 'PRE_TAX') as BillingSettingsView['discountBase'],
    invoiceNumberTemplate: row?.invoiceNumberTemplate ?? 'INV/{FY}/{SEQ:5}',
    kotPrefix: row?.kotPrefix ?? 'K',
    kotDailyReset: row?.kotDailyReset ?? true,
    kotCopies: row?.kotCopies ?? 1,
    kdsWarningMinutes: row?.kdsWarningMinutes ?? 10,
    kdsOverdueMinutes: row?.kdsOverdueMinutes ?? 20,
    defaultCreditTermDays: row?.defaultCreditTermDays ?? 7,
    blockOverdueCredit: row?.blockOverdueCredit ?? false,
    upiVpa: row?.upiVpa ?? '',
    upiPayeeName: row?.upiPayeeName ?? '',
    receiptHeader: row?.receiptHeader ?? '',
    receiptFooter: row?.receiptFooter ?? 'Thank you! Visit again.',
    printUpiQr: row?.printUpiQr ?? true,
    autoPrintKot: row?.autoPrintKot ?? true,
    autoPrintBill: row?.autoPrintBill ?? false,
    receiptShowHsn: row?.receiptShowHsn ?? false,
    receiptShowBreakup: row?.receiptShowBreakup ?? true,
    billCopies: row?.billCopies ?? 1,
    kotShowGuestName: row?.kotShowGuestName ?? false,
    requireVoidReason: row?.requireVoidReason ?? true,
    inventoryMode: (row?.inventoryMode ?? 'DISABLED') as BillingSettingsView['inventoryMode'],
    inventoryDeductionMode: (row?.inventoryDeductionMode ?? 'ON_SALE_ASYNC') as BillingSettingsView['inventoryDeductionMode'],
    autoUnavailableOnZeroStock: row?.autoUnavailableOnZeroStock ?? false,
    inventoryBlindCount: row?.inventoryBlindCount ?? true,
    inventoryAllowNegativeStock: row?.inventoryAllowNegativeStock ?? true,
    customCharges: Array.isArray(row?.customCharges)
      ? (row.customCharges as BillingSettingsView['customCharges'])
      : [],
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Billing Settings"
        description="Configure GST compliance, independent KOT/bill printing, charges, credit rules, and stock tracking."
      />
      <BillingClient key={outlet.outletId} initial={initial} />
    </div>
  );
}
