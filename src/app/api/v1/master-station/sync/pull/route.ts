import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';
import {
  cancellationReasons,
  cookingInstructionPresets,
  kitchenStations,
  orderChannels,
  outletOrderChannels,
  outletPaymentMethods,
  outletSettings,
  outletSyncCursors,
  paymentMethods,
} from '@/db/schema';
import { withAdminTx } from '@/db/rls';
import {
  authenticateStation,
  requireStationActive,
  verifyStationPop,
} from '@/lib/station/auth';
import { loadCatalogBundle } from '@/lib/station/bundles/catalog';
import { loadOutletDiscountsTx } from '@/lib/station/bundles/discounts';
import { loadInventoryBundle } from '@/lib/station/bundles/inventory';
import { loadStaffSyncBundle } from '@/lib/station/bundles/staff';
import { loadTablesBundle } from '@/lib/station/bundles/tables';
import { getPlatformRulesSnapshot } from '@/lib/station/events';
import { todayIstDateString } from '@/lib/station/india';
import { ensureOutletDefaults } from '@/lib/station/outlet-defaults';
import {
  checkProtocolCompat,
  MIN_SUPPORTED_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  SERVER_CAPABILITIES,
  stationErrorResponse,
  stationJson,
} from '@/lib/station/protocol';
import { activeTaxSlabsOn } from '@/lib/station/rules';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function parseSince(sp: URLSearchParams, key: string): number {
  const raw = sp.get(key);
  if (!raw || !/^\d+$/.test(raw.trim())) return 0;
  return Number(raw.trim());
}

export async function GET(req: Request) {
  try {
    const now = new Date();
    checkProtocolCompat(req.headers);
    const station = await authenticateStation(req.headers);
    verifyStationPop(req.headers, station.stationId, station.pubkeyB64, Math.floor(now.getTime() / 1000));
    requireStationActive(station);

    const sp = new URL(req.url).searchParams;
    const settingsSince = parseSince(sp, 'settings_since');
    const staffSince = parseSince(sp, 'staff_since');
    const catalogSince = parseSince(sp, 'catalog_since');
    const tablesSince = parseSince(sp, 'tables_since');
    const inventorySince = parseSince(sp, 'inventory_since');
    const rulesSnap = await getPlatformRulesSnapshot();

    const payload = await withAdminTx(async (tx) => {
      await ensureOutletDefaults(tx, station.tenantId, station.outletId);

      const [cur] = await tx
        .select({
          settingsVersion: outletSyncCursors.settingsVersion,
          staffVersion: outletSyncCursors.staffVersion,
          catalogVersion: outletSyncCursors.catalogVersion,
          tablesVersion: outletSyncCursors.tablesVersion,
          inventoryVersion: outletSyncCursors.inventoryVersion,
        })
        .from(outletSyncCursors)
        .where(eq(outletSyncCursors.outletId, station.outletId))
        .limit(1);

      const cursors = {
        settings_version: Number(cur?.settingsVersion ?? 0),
        staff_version: Number(cur?.staffVersion ?? 0),
        catalog_version: Number(cur?.catalogVersion ?? 0),
        tables_version: Number(cur?.tablesVersion ?? 0),
        inventory_version: Number(cur?.inventoryVersion ?? 0),
      };

      const out: Record<string, unknown> = {
        cursors,
        protocol_version: PROTOCOL_VERSION,
        min_protocol_version: MIN_SUPPORTED_PROTOCOL_VERSION,
        capabilities: SERVER_CAPABILITIES,
        server_time_utc: now.toISOString(),
      };

      if (cursors.settings_version > settingsSince) {
        const [rawSettings] = await tx
          .select({
            outlet_id: outletSettings.outletId,
            gst_registration_type: outletSettings.gstRegistrationType,
            tax_pricing_mode: outletSettings.taxPricingMode,
            rounding_mode: outletSettings.roundingMode,
            discount_base: outletSettings.discountBase,
            invoice_number_template: outletSettings.invoiceNumberTemplate,
            kot_prefix: outletSettings.kotPrefix,
            kot_daily_reset: outletSettings.kotDailyReset,
            session_ttl_hours: outletSettings.sessionTtlHours,
            kds_warning_minutes: outletSettings.kdsWarningMinutes,
            kds_overdue_minutes: outletSettings.kdsOverdueMinutes,
            default_credit_term_days: outletSettings.defaultCreditTermDays,
            block_overdue_credit: outletSettings.blockOverdueCredit,
            upi_vpa: outletSettings.upiVpa,
            upi_payee_name: outletSettings.upiPayeeName,
            receipt_header: outletSettings.receiptHeader,
            receipt_footer: outletSettings.receiptFooter,
            print_upi_qr: outletSettings.printUpiQr,
            auto_print_kot: outletSettings.autoPrintKot,
            auto_print_bill: outletSettings.autoPrintBill,
            receipt_show_hsn: outletSettings.receiptShowHsn,
            receipt_show_breakup: outletSettings.receiptShowBreakup,
            bill_copies: outletSettings.billCopies,
            kot_show_guest_name: outletSettings.kotShowGuestName,
            require_void_reason: outletSettings.requireVoidReason,
            custom_charges: outletSettings.customCharges,
            inventory_mode: outletSettings.inventoryMode,
            inventory_deduction_mode: outletSettings.inventoryDeductionMode,
            auto_unavailable_on_zero_stock: outletSettings.autoUnavailableOnZeroStock,
            price_alert_threshold_bps: outletSettings.priceAlertThresholdBps,
            version: outletSettings.version,
            updated_at: outletSettings.updatedAt,
          })
          .from(outletSettings)
          .where(eq(outletSettings.outletId, station.outletId))
          .limit(1);

        const chRows = await tx
          .select({
            code: orderChannels.code,
            label: orderChannels.label,
            requires_table: orderChannels.requiresTable,
            requires_address: orderChannels.requiresAddress,
            requires_phone: orderChannels.requiresPhone,
            is_active: sql<boolean>`COALESCE(${outletOrderChannels.isEnabled}, ${orderChannels.isActive})`,
            display_order: sql<number>`COALESCE(${outletOrderChannels.displayOrder}, ${orderChannels.displayOrder})`,
          })
          .from(orderChannels)
          .leftJoin(
            outletOrderChannels,
            and(
              eq(outletOrderChannels.outletId, station.outletId),
              sql`upper(${outletOrderChannels.orderChannelCode}) = upper(${orderChannels.code})`,
            ),
          )
          .where(eq(orderChannels.tenantId, station.tenantId))
          .orderBy(sql`COALESCE(${outletOrderChannels.displayOrder}, ${orderChannels.displayOrder})`);

        const pmRows = await tx
          .select({
            code: paymentMethods.code,
            name: paymentMethods.name,
            is_credit_account: paymentMethods.isCreditAccount,
            requires_reference: paymentMethods.requiresReference,
            requires_customer: paymentMethods.requiresCustomer,
            is_active: sql<boolean>`COALESCE(${outletPaymentMethods.isEnabled}, ${paymentMethods.isActive})`,
            display_order: sql<number>`COALESCE(${outletPaymentMethods.displayOrder}, ${paymentMethods.displayOrder})`,
          })
          .from(paymentMethods)
          .leftJoin(
            outletPaymentMethods,
            and(
              eq(outletPaymentMethods.outletId, station.outletId),
              sql`upper(${outletPaymentMethods.paymentMethodCode}) = upper(${paymentMethods.code})`,
            ),
          )
          .where(eq(paymentMethods.tenantId, station.tenantId))
          .orderBy(sql`COALESCE(${outletPaymentMethods.displayOrder}, ${paymentMethods.displayOrder})`);

        const ksRows = await tx
          .select({
            id: kitchenStations.id,
            outlet_id: kitchenStations.outletId,
            code: kitchenStations.code,
            name: kitchenStations.name,
            display_order: kitchenStations.displayOrder,
            is_active: kitchenStations.isActive,
            version: kitchenStations.version,
          })
          .from(kitchenStations)
          .where(eq(kitchenStations.outletId, station.outletId))
          .orderBy(asc(kitchenStations.displayOrder));

        const crRows = await tx
          .select({
            id: cancellationReasons.id,
            text: cancellationReasons.reason,
            display_order: cancellationReasons.displayOrder,
            is_active: cancellationReasons.isActive,
          })
          .from(cancellationReasons)
          .where(eq(cancellationReasons.tenantId, station.tenantId))
          .orderBy(asc(cancellationReasons.displayOrder));

        const ciRows = await tx
          .select({
            id: cookingInstructionPresets.id,
            text: cookingInstructionPresets.label,
            display_order: cookingInstructionPresets.displayOrder,
            is_active: cookingInstructionPresets.isActive,
          })
          .from(cookingInstructionPresets)
          .where(
            and(
              eq(cookingInstructionPresets.tenantId, station.tenantId),
              or(
                isNull(cookingInstructionPresets.outletId),
                eq(cookingInstructionPresets.outletId, station.outletId),
              ),
            ),
          )
          .orderBy(asc(cookingInstructionPresets.displayOrder));

        const discountsList = await loadOutletDiscountsTx(tx, station.tenantId, station.outletId);

        out.settings_bundle = {
          outlet_settings: rawSettings
            ? {
                ...rawSettings,
                version: Number(rawSettings.version),
                updated_at: new Date(rawSettings.updated_at).toISOString(),
              }
            : null,
          tax_slabs: activeTaxSlabsOn(rulesSnap, todayIstDateString(now)),
          platform_rules: rulesSnap.rules,
          order_channels: chRows,
          payment_methods: pmRows,
          kitchen_stations: ksRows.map((k) => ({ ...k, version: Number(k.version) })),
          cancellation_reasons: crRows,
          cooking_instructions: ciRows,
          discounts: discountsList,
        };
      }

      if (cursors.staff_version > staffSince) {
        out.staff_bundle = await loadStaffSyncBundle(tx, station.tenantId, station.outletId);
      }
      if (cursors.catalog_version > catalogSince) {
        out.catalog_bundle = await loadCatalogBundle(tx, station.tenantId, station.outletId);
      }
      if (cursors.tables_version > tablesSince) {
        out.tables_bundle = await loadTablesBundle(tx, station.outletId);
      }
      if (cursors.inventory_version > inventorySince) {
        const inv = await loadInventoryBundle(tx, station.outletId);
        if (inv) out.inventory_bundle = inv;
      }

      return out;
    });

    return stationJson(payload, 200, req);
  } catch (err) {
    return stationErrorResponse(err, req);
  }
}
