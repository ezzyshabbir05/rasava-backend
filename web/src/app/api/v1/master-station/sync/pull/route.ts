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

    const payload = await withAdminTx(async (client) => {
      await ensureOutletDefaults(client, station.tenantId, station.outletId);

      const curRes = await client.query<{
        settings_version: string;
        staff_version: string;
        catalog_version: string;
        tables_version: string;
        inventory_version: string;
      }>(
        `SELECT settings_version::text AS settings_version,
                staff_version::text AS staff_version,
                catalog_version::text AS catalog_version,
                tables_version::text AS tables_version,
                inventory_version::text AS inventory_version
         FROM outlet_sync_cursors
         WHERE outlet_id = $1`,
        [station.outletId],
      );
      const cur = curRes.rows[0];
      const cursors = {
        settings_version: Number(cur?.settings_version ?? 0),
        staff_version: Number(cur?.staff_version ?? 0),
        catalog_version: Number(cur?.catalog_version ?? 0),
        tables_version: Number(cur?.tables_version ?? 0),
        inventory_version: Number(cur?.inventory_version ?? 0),
      };

      const out: Record<string, unknown> = {
        cursors,
        protocol_version: PROTOCOL_VERSION,
        min_protocol_version: MIN_SUPPORTED_PROTOCOL_VERSION,
        capabilities: SERVER_CAPABILITIES,
        server_time_utc: now.toISOString(),
      };

      if (cursors.settings_version > settingsSince) {
        const setRes = await client.query(
          `SELECT outlet_id, gst_registration_type, tax_pricing_mode, rounding_mode, discount_base,
                  invoice_number_template, kot_prefix, kot_daily_reset, session_ttl_hours,
                  kds_warning_minutes, kds_overdue_minutes, default_credit_term_days, block_overdue_credit,
                  upi_vpa, upi_payee_name, receipt_header, receipt_footer,
                  print_upi_qr, auto_print_kot, auto_print_bill,
                  receipt_show_hsn, receipt_show_breakup, bill_copies, kot_show_guest_name, require_void_reason,
                  custom_charges, inventory_mode, inventory_deduction_mode,
                  auto_unavailable_on_zero_stock, price_alert_threshold_bps,
                  version::text AS version, updated_at
           FROM outlet_settings
           WHERE outlet_id = $1`,
          [station.outletId],
        );
        const chRes = await client.query(
          `SELECT oc.code, oc.label, oc.requires_table, oc.requires_address, oc.requires_phone,
                  COALESCE(ooc.is_enabled, oc.is_active) AS is_active,
                  COALESCE(ooc.display_order, oc.display_order) AS display_order
           FROM order_channels oc
           LEFT JOIN outlet_order_channels ooc
             ON ooc.outlet_id = $2 AND upper(ooc.order_channel_code) = upper(oc.code)
           WHERE oc.tenant_id = $1
           ORDER BY COALESCE(ooc.display_order, oc.display_order)`,
          [station.tenantId, station.outletId],
        );
        const pmRes = await client.query(
          `SELECT pm.code, pm.name, pm.is_credit_account, pm.requires_reference, pm.requires_customer,
                  COALESCE(opm.is_enabled, pm.is_active) AS is_active,
                  COALESCE(opm.display_order, pm.display_order) AS display_order
           FROM payment_methods pm
           LEFT JOIN outlet_payment_methods opm
             ON opm.outlet_id = $2 AND upper(opm.payment_method_code) = upper(pm.code)
           WHERE pm.tenant_id = $1
           ORDER BY COALESCE(opm.display_order, pm.display_order)`,
          [station.tenantId, station.outletId],
        );
        const ksRes = await client.query(
          `SELECT id, outlet_id, code, name, display_order, is_active, version::text AS version
           FROM kitchen_stations WHERE outlet_id = $1 ORDER BY display_order`,
          [station.outletId],
        );
        const crRes = await client.query(
          `SELECT id, reason AS text, display_order, is_active
           FROM cancellation_reasons WHERE tenant_id = $1 ORDER BY display_order`,
          [station.tenantId],
        );
        const ciRes = await client.query(
          `SELECT id, label AS text, display_order, is_active
           FROM cooking_instruction_presets
           WHERE tenant_id = $1 AND (outlet_id IS NULL OR outlet_id = $2)
           ORDER BY display_order`,
          [station.tenantId, station.outletId],
        );
        const discountsList = await loadOutletDiscountsTx(client, station.tenantId, station.outletId);

        const rawSettings = setRes.rows[0];
        const outletSettings = rawSettings
          ? {
              ...rawSettings,
              version: Number(rawSettings.version),
              updated_at: new Date(rawSettings.updated_at).toISOString(),
            }
          : null;

        out.settings_bundle = {
          outlet_settings: outletSettings,
          tax_slabs: activeTaxSlabsOn(rulesSnap, todayIstDateString(now)),
          platform_rules: rulesSnap.rules,
          order_channels: chRes.rows,
          payment_methods: pmRes.rows,
          kitchen_stations: ksRes.rows.map((k) => ({ ...k, version: Number(k.version) })),
          cancellation_reasons: crRes.rows,
          cooking_instructions: ciRes.rows,
          discounts: discountsList,
        };
      }

      if (cursors.staff_version > staffSince) {
        out.staff_bundle = await loadStaffSyncBundle(client, station.tenantId, station.outletId);
      }
      if (cursors.catalog_version > catalogSince) {
        out.catalog_bundle = await loadCatalogBundle(client, station.tenantId, station.outletId);
      }
      if (cursors.tables_version > tablesSince) {
        out.tables_bundle = await loadTablesBundle(client, station.outletId);
      }
      if (cursors.inventory_version > inventorySince) {
        const inv = await loadInventoryBundle(client, station.outletId);
        if (inv) out.inventory_bundle = inv;
      }

      return out;
    });

    return stationJson(payload, 200, req);
  } catch (err) {
    return stationErrorResponse(err, req);
  }
}
