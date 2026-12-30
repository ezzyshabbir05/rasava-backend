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

  const row = await withTenantTx(ctx.tenantId, async (client) => {
    const res = await client.query<{
      gst_registration_type: BillingSettingsView['gstRegistrationType'];
      tax_pricing_mode: BillingSettingsView['taxPricingMode'];
      rounding_mode: BillingSettingsView['roundingMode'];
      discount_base: BillingSettingsView['discountBase'];
      invoice_number_template: string;
      kot_prefix: string;
      upi_vpa: string | null;
      upi_payee_name: string | null;
      receipt_header: string;
      receipt_footer: string;
      print_upi_qr: boolean;
      auto_print_kot: boolean;
      auto_print_bill: boolean;
      require_void_reason: boolean;
    }>(
      `SELECT gst_registration_type, tax_pricing_mode, rounding_mode, discount_base,
              invoice_number_template, kot_prefix, upi_vpa, upi_payee_name,
              receipt_header, receipt_footer, print_upi_qr, auto_print_kot,
              auto_print_bill, require_void_reason
       FROM outlet_settings WHERE outlet_id = $1`,
      [outlet.outletId],
    );
    return res.rows[0] ?? null;
  });

  const initial: BillingSettingsView = {
    outletId: outlet.outletId,
    gstRegistrationType: row?.gst_registration_type ?? 'UNREGISTERED',
    taxPricingMode: row?.tax_pricing_mode ?? 'EXCLUSIVE',
    roundingMode: row?.rounding_mode ?? 'NEAREST_WHOLE',
    discountBase: row?.discount_base ?? 'PRE_TAX',
    invoiceNumberTemplate: row?.invoice_number_template ?? 'INV/{FY}/{SEQ:5}',
    kotPrefix: row?.kot_prefix ?? 'K',
    upiVpa: row?.upi_vpa ?? '',
    upiPayeeName: row?.upi_payee_name ?? '',
    receiptHeader: row?.receipt_header ?? '',
    receiptFooter: row?.receipt_footer ?? 'Thank you! Visit again.',
    printUpiQr: row?.print_upi_qr ?? true,
    autoPrintKot: row?.auto_print_kot ?? true,
    autoPrintBill: row?.auto_print_bill ?? false,
    requireVoidReason: row?.require_void_reason ?? true,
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
