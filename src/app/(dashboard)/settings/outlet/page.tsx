import { asc, eq } from 'drizzle-orm';
import {
  happyHourRules,
  kitchenStations,
  orderChannels,
  outletOrderChannels,
  outlets,
  outletSettings,
  terminalProfiles,
  virtualBrands,
} from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { CHANNEL_TEMPLATES, resolveOperationalConfig } from '@/lib/outlet-capabilities';
import { PageHeader } from '@/components/shell/page-header';
import { OutletProfileClient, type ChannelViewRow, type TerminalProfileRow } from './outlet-profile-client';

export const metadata = { title: 'Outlet Profile & Modes' };

export default async function OutletProfilePage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.settings.manage',
  );

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const [outletRow] = await tx
      .select({
        outletType: outlets.outletType,
        ownershipType: outlets.ownershipType,
        tradeName: outlets.tradeName,
        dayCutoffHour: outlets.dayCutoffHour,
      })
      .from(outlets)
      .where(eq(outlets.id, outlet.outletId))
      .limit(1);

    const [settingsRow] = await tx
      .select({
        inventoryMode: outletSettings.inventoryMode,
        operationalConfig: outletSettings.operationalConfig,
      })
      .from(outletSettings)
      .where(eq(outletSettings.outletId, outlet.outletId))
      .limit(1);

    const tenantChannels = await tx
      .select({
        code: orderChannels.code,
        label: orderChannels.label,
        paymentTimingOverride: orderChannels.paymentTimingOverride,
        kitchenHandlingHint: orderChannels.kitchenHandlingHint,
        taxSupplyType: orderChannels.taxSupplyType,
        autoApplyPackingCharges: orderChannels.autoApplyPackingCharges,
        allowDiscounts: orderChannels.allowDiscounts,
        isActive: orderChannels.isActive,
      })
      .from(orderChannels)
      .where(eq(orderChannels.tenantId, ctx.tenantId));

    const outletOverrides = await tx
      .select({
        orderChannelCode: outletOrderChannels.orderChannelCode,
        isEnabled: outletOrderChannels.isEnabled,
        displayLabel: outletOrderChannels.displayLabel,
        paymentTimingOverride: outletOrderChannels.paymentTimingOverride,
        autoApplyPackingCharges: outletOrderChannels.autoApplyPackingCharges,
        allowDiscounts: outletOrderChannels.allowDiscounts,
      })
      .from(outletOrderChannels)
      .where(eq(outletOrderChannels.outletId, outlet.outletId));

    const stations = await tx
      .select({ code: kitchenStations.code, name: kitchenStations.name })
      .from(kitchenStations)
      .where(eq(kitchenStations.outletId, outlet.outletId))
      .orderBy(asc(kitchenStations.displayOrder));

    const profiles = await tx
      .select({
        id: terminalProfiles.id,
        code: terminalProfiles.code,
        name: terminalProfiles.name,
        defaultPosMode: terminalProfiles.defaultPosMode,
        defaultChannelCode: terminalProfiles.defaultChannelCode,
        allowedRoutes: terminalProfiles.allowedRoutes,
        allowedStationCodes: terminalProfiles.allowedStationCodes,
        posDensity: terminalProfiles.posDensity,
        isDefault: terminalProfiles.isDefault,
        isActive: terminalProfiles.isActive,
      })
      .from(terminalProfiles)
      .where(eq(terminalProfiles.outletId, outlet.outletId))
      .orderBy(asc(terminalProfiles.name));

    const brands = await tx
      .select({
        id: virtualBrands.id,
        code: virtualBrands.code,
        name: virtualBrands.name,
        channelCodes: virtualBrands.channelCodes,
        accentLabel: virtualBrands.accentLabel,
        isActive: virtualBrands.isActive,
      })
      .from(virtualBrands)
      .where(eq(virtualBrands.outletId, outlet.outletId))
      .orderBy(asc(virtualBrands.displayOrder), asc(virtualBrands.name));

    const happyHours = await tx
      .select({
        id: happyHourRules.id,
        name: happyHourRules.name,
        daysOfWeek: happyHourRules.daysOfWeek,
        startTime: happyHourRules.startTime,
        endTime: happyHourRules.endTime,
        discountBps: happyHourRules.discountBps,
        isActive: happyHourRules.isActive,
      })
      .from(happyHourRules)
      .where(eq(happyHourRules.outletId, outlet.outletId))
      .orderBy(asc(happyHourRules.name));

    const tenantMap = new Map(tenantChannels.map((c) => [c.code.toUpperCase(), c]));
    const ovMap = new Map(outletOverrides.map((c) => [c.orderChannelCode.toUpperCase(), c]));
    const allCodes = new Set([...Object.keys(CHANNEL_TEMPLATES), ...tenantMap.keys()]);

    const channels: ChannelViewRow[] = Array.from(allCodes).map((code) => {
      const tpl = CHANNEL_TEMPLATES[code];
      const tc = tenantMap.get(code);
      const ov = ovMap.get(code);
      return {
        code,
        defaultLabel: tc?.label ?? tpl?.label ?? code,
        displayLabel: ov?.displayLabel ?? null,
        isEnabled: ov?.isEnabled ?? tc?.isActive ?? false,
        paymentTimingOverride: (ov?.paymentTimingOverride ?? null) as ChannelViewRow['paymentTimingOverride'],
        basePaymentTiming: (tc?.paymentTimingOverride ?? tpl?.paymentTimingOverride ?? 'INHERIT') as ChannelViewRow['basePaymentTiming'],
        kitchenHandlingHint: tc?.kitchenHandlingHint ?? tpl?.kitchenHandlingHint ?? 'NONE',
        taxSupplyType: tc?.taxSupplyType ?? tpl?.taxSupplyType ?? 'RESTAURANT_SERVICE',
        autoApplyPackingCharges: ov?.autoApplyPackingCharges ?? null,
        baseAutoPacking: tc?.autoApplyPackingCharges ?? tpl?.autoApplyPackingCharges ?? false,
        allowDiscounts: ov?.allowDiscounts ?? null,
        baseAllowDiscounts: tc?.allowDiscounts ?? tpl?.allowDiscounts ?? true,
      };
    });

    return {
      outletType: outletRow?.outletType ?? 'DINE_IN',
      ownershipType: outletRow?.ownershipType ?? 'INDEPENDENT',
      tradeName: outletRow?.tradeName ?? outlet.tradeName,
      dayCutoffHour: outletRow?.dayCutoffHour ?? 4,
      inventoryMode: settingsRow?.inventoryMode ?? 'DISABLED',
      config: resolveOperationalConfig(outletRow?.outletType, settingsRow?.operationalConfig),
      channels,
      stations,
      profiles: profiles.map((p): TerminalProfileRow => ({
        id: p.id,
        code: p.code,
        name: p.name,
        defaultPosMode: p.defaultPosMode as TerminalProfileRow['defaultPosMode'],
        defaultChannelCode: p.defaultChannelCode,
        allowedRoutes: Array.isArray(p.allowedRoutes) ? (p.allowedRoutes as string[]) : [],
        allowedStationCodes: Array.isArray(p.allowedStationCodes) ? (p.allowedStationCodes as string[]) : [],
        posDensity: p.posDensity as TerminalProfileRow['posDensity'],
        isDefault: p.isDefault,
        isActive: p.isActive,
      })),
      virtualBrands: brands.map((b) => ({
        id: b.id,
        code: b.code,
        name: b.name,
        channelCodes: Array.isArray(b.channelCodes) ? (b.channelCodes as string[]) : [],
        accentLabel: b.accentLabel,
        isActive: b.isActive,
      })),
      happyHours: happyHours.map((h) => ({
        id: h.id,
        name: h.name,
        daysOfWeek: Array.isArray(h.daysOfWeek) ? (h.daysOfWeek as number[]) : [],
        startTime: h.startTime,
        endTime: h.endTime,
        discountBps: h.discountBps,
        isActive: h.isActive,
      })),
    };
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Outlet Profile & Modes"
        description="Choose a restaurant archetype preset (non-destructive) and fine-tune service flow, channels, kitchen pacing, virtual brands, happy hours, and terminal overlays."
      />
      <OutletProfileClient
        key={outlet.outletId}
        outletId={outlet.outletId}
        initialOutletType={data.outletType}
        initialOwnershipType={data.ownershipType}
        initialDayCutoffHour={data.dayCutoffHour}
        initialConfig={data.config}
        initialChannels={data.channels}
        stations={data.stations}
        initialProfiles={data.profiles}
        initialVirtualBrands={data.virtualBrands}
        initialHappyHours={data.happyHours}
      />
    </div>
  );
}
