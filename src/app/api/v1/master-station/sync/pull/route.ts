import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';
import {
  cancellationReasons,
  cookingInstructionPresets,
  happyHourRules,
  kitchenStations,
  orderChannels,
  outletOrderChannels,
  outletPaymentMethods,
  outlets,
  outletSettings,
  outletSyncCursors,
  paymentMethods,
  terminalProfiles,
  virtualBrands,
} from '@/db/schema';
import { resolveOperationalConfig } from '@/lib/outlet-capabilities';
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
        const [outletRow] = await tx
          .select({ outletType: outlets.outletType })
          .from(outlets)
          .where(eq(outlets.id, station.outletId))
          .limit(1);

        const [rawSettings] = await tx
          .select({
            outlet_id: outletSettings.outletId,
            gst_registration_type: outletSettings.gstRegistrationType,
            specified_premises_18pct: outletSettings.specifiedPremises18pct,
            tax_pricing_mode: outletSettings.taxPricingMode,
            rounding_mode: outletSettings.roundingMode,
            discount_base: outletSettings.discountBase,
            invoice_number_template: outletSettings.invoiceNumberTemplate,
            kot_prefix: outletSettings.kotPrefix,
            kot_daily_reset: outletSettings.kotDailyReset,
            kot_copies: outletSettings.kotCopies,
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
            inventory_blind_count: outletSettings.inventoryBlindCount,
            inventory_allow_negative_stock: outletSettings.inventoryAllowNegativeStock,
            price_alert_threshold_bps: outletSettings.priceAlertThresholdBps,
            operational_config: outletSettings.operationalConfig,
            version: outletSettings.version,
            updated_at: outletSettings.updatedAt,
          })
          .from(outletSettings)
          .where(eq(outletSettings.outletId, station.outletId))
          .limit(1);

        const resolvedConfig = resolveOperationalConfig(
          outletRow?.outletType,
          rawSettings?.operational_config,
        );

        const chRows = await tx
          .select({
            code: orderChannels.code,
            label: sql<string>`COALESCE(${outletOrderChannels.displayLabel}, ${orderChannels.label})`,
            requires_table: orderChannels.requiresTable,
            requires_address: orderChannels.requiresAddress,
            requires_phone: orderChannels.requiresPhone,
            requires_rider: orderChannels.requiresRider,
            payment_timing_override: sql<string>`COALESCE(${outletOrderChannels.paymentTimingOverride}, ${orderChannels.paymentTimingOverride})`,
            kitchen_handling_hint: orderChannels.kitchenHandlingHint,
            tax_supply_type: orderChannels.taxSupplyType,
            auto_apply_packing_charges: sql<boolean>`COALESCE(${outletOrderChannels.autoApplyPackingCharges}, ${orderChannels.autoApplyPackingCharges})`,
            channel_short_prefix: orderChannels.channelShortPrefix,
            allow_discounts: sql<boolean>`COALESCE(${outletOrderChannels.allowDiscounts}, ${orderChannels.allowDiscounts})`,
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

        const tpRows = await tx
          .select({
            id: terminalProfiles.id,
            code: terminalProfiles.code,
            name: terminalProfiles.name,
            default_pos_mode: terminalProfiles.defaultPosMode,
            default_channel_code: terminalProfiles.defaultChannelCode,
            allowed_routes: terminalProfiles.allowedRoutes,
            allowed_station_codes: terminalProfiles.allowedStationCodes,
            pos_density: terminalProfiles.posDensity,
            is_default: terminalProfiles.isDefault,
            is_active: terminalProfiles.isActive,
            version: terminalProfiles.version,
          })
          .from(terminalProfiles)
          .where(eq(terminalProfiles.outletId, station.outletId))
          .orderBy(asc(terminalProfiles.name));

        const vbRows = await tx
          .select({
            id: virtualBrands.id,
            code: virtualBrands.code,
            name: virtualBrands.name,
            channel_codes: virtualBrands.channelCodes,
            accent_label: virtualBrands.accentLabel,
            display_order: virtualBrands.displayOrder,
            is_active: virtualBrands.isActive,
            version: virtualBrands.version,
          })
          .from(virtualBrands)
          .where(eq(virtualBrands.outletId, station.outletId))
          .orderBy(asc(virtualBrands.displayOrder), asc(virtualBrands.name));

        const hhRows = await tx
          .select({
            id: happyHourRules.id,
            name: happyHourRules.name,
            days_of_week: happyHourRules.daysOfWeek,
            start_time: happyHourRules.startTime,
            end_time: happyHourRules.endTime,
            discount_bps: happyHourRules.discountBps,
            category_ids: happyHourRules.categoryIds,
            channel_codes: happyHourRules.channelCodes,
            is_active: happyHourRules.isActive,
            version: happyHourRules.version,
          })
          .from(happyHourRules)
          .where(eq(happyHourRules.outletId, station.outletId))
          .orderBy(asc(happyHourRules.name));

        const discountsList = await loadOutletDiscountsTx(tx, station.tenantId, station.outletId);

        out.settings_bundle = {
          outlet_type: outletRow?.outletType ?? 'DINE_IN',
          outlet_settings: rawSettings
            ? {
                ...rawSettings,
                operational_config: resolvedConfig,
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
          terminal_profiles: tpRows.map((tp) => ({ ...tp, version: Number(tp.version) })),
          virtual_brands: vbRows.map((vb) => ({ ...vb, version: Number(vb.version) })),
          happy_hour_rules: hhRows.map((hh) => ({ ...hh, version: Number(hh.version) })),
        };
      }

      if (cursors.staff_version > staffSince) {
        out.staff_bundle = await loadStaffSyncBundle(tx, station.tenantId, station.outletId);
      }
      if (cursors.catalog_version > catalogSince) {
        const { bundle, newCatalogVersion } = await loadCatalogBundle(tx, station.tenantId, station.outletId);
        out.catalog_bundle = bundle;
        if (newCatalogVersion !== null) {
          cursors.catalog_version = newCatalogVersion;
        }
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
