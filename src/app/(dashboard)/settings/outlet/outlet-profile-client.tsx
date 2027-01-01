'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  applyArchetypePresetAction,
  updateOperationalConfigAction,
  updateOutletChannelAction,
  upsertTerminalProfileAction,
} from '@/app/actions/outlet-config-actions';
import { updateOutletOwnershipAction } from '@/app/actions/inventory-settings-actions';
import {
  OWNERSHIP_PRESETS,
  OWNERSHIP_TYPES,
  type OwnershipType,
} from '@/lib/inventory-settings';
import {
  createHappyHourRuleAction,
  toggleHappyHourRuleAction,
  toggleVirtualBrandAction,
  upsertVirtualBrandAction,
} from '@/app/actions/vertical-modules-actions';
import {
  diffArchetypePreset,
  OUTLET_ARCHETYPES,
  OUTLET_TYPE_CODES,
  type OperationalConfig,
  type OutletTypeCode,
} from '@/lib/outlet-capabilities';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export interface ChannelViewRow {
  code: string;
  defaultLabel: string;
  displayLabel: string | null;
  isEnabled: boolean;
  paymentTimingOverride: 'INHERIT' | 'PAY_FIRST' | 'PAY_LATER' | null;
  basePaymentTiming: 'INHERIT' | 'PAY_FIRST' | 'PAY_LATER';
  kitchenHandlingHint: string;
  taxSupplyType: string;
  autoApplyPackingCharges: boolean | null;
  baseAutoPacking: boolean;
  allowDiscounts: boolean | null;
  baseAllowDiscounts: boolean;
}

export interface TerminalProfileRow {
  id: string;
  code: string;
  name: string;
  defaultPosMode: 'TABLES' | 'QUICK_ORDER' | 'ACTIVE_CHECKS' | 'TOKEN_QUEUE' | 'DELIVERY_HUB' | null;
  defaultChannelCode: string | null;
  allowedRoutes: string[];
  allowedStationCodes: string[];
  posDensity: 'COMPACT_GRID' | 'STANDARD' | 'VISUAL_CARDS' | null;
  isDefault: boolean;
  isActive: boolean;
}

export interface VirtualBrandView {
  id: string;
  code: string;
  name: string;
  channelCodes: string[];
  accentLabel: string;
  isActive: boolean;
}

export interface HappyHourView {
  id: string;
  name: string;
  daysOfWeek: number[];
  startTime: string;
  endTime: string;
  discountBps: number;
  isActive: boolean;
}

export function OutletProfileClient({
  outletId,
  initialOutletType,
  initialOwnershipType = 'INDEPENDENT',
  initialDayCutoffHour,
  initialConfig,
  initialChannels,
  stations,
  initialProfiles,
  initialVirtualBrands = [],
  initialHappyHours = [],
}: {
  outletId: string;
  initialOutletType: string;
  initialOwnershipType?: string;
  initialDayCutoffHour: number;
  initialConfig: OperationalConfig;
  initialChannels: ChannelViewRow[];
  stations: Array<{ code: string; name: string }>;
  initialProfiles: TerminalProfileRow[];
  initialVirtualBrands?: VirtualBrandView[];
  initialHappyHours?: HappyHourView[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [config, setConfig] = useState<OperationalConfig>(initialConfig);
  const [ownershipType, setOwnershipType] = useState<OwnershipType>(
    (OWNERSHIP_TYPES.includes(initialOwnershipType as OwnershipType)
      ? initialOwnershipType
      : 'INDEPENDENT') as OwnershipType,
  );
  const [applyOwnershipDefaults, setApplyOwnershipDefaults] = useState(true);
  const [dayCutoffHour, setDayCutoffHour] = useState(initialDayCutoffHour);
  const [channels, setChannels] = useState<ChannelViewRow[]>(initialChannels);
  const [presetTarget, setPresetTarget] = useState<OutletTypeCode | null>(null);
  const [applyChannels, setApplyChannels] = useState(true);
  const [applyStations, setApplyStations] = useState(false);
  const [applyDefaults, setApplyDefaults] = useState(true);

  const [profileDialogOpen, setProfileDialogOpen] = useState(false);
  const [pfCode, setPfCode] = useState('');
  const [pfName, setPfName] = useState('');
  const [pfMode, setPfMode] = useState<NonNullable<TerminalProfileRow['defaultPosMode']>>('QUICK_ORDER');
  const [pfChannel, setPfChannel] = useState('COUNTER');
  const [pfDensity, setPfDensity] = useState<NonNullable<TerminalProfileRow['posDensity']>>('COMPACT_GRID');
  const [pfDefault, setPfDefault] = useState(false);

  const [vbName, setVbName] = useState('');
  const [vbCode, setVbCode] = useState('');
  const [hhName, setHhName] = useState('');
  const [hhStart, setHhStart] = useState('17:00');
  const [hhEnd, setHhEnd] = useState('20:00');
  const [hhPct, setHhPct] = useState('20');

  const activePreset =
    OUTLET_ARCHETYPES[initialOutletType as OutletTypeCode] ?? OUTLET_ARCHETYPES.DINE_IN;

  const presetDiff = useMemo(() => {
    if (!presetTarget) return [];
    return diffArchetypePreset(config, OUTLET_ARCHETYPES[presetTarget].config);
  }, [presetTarget, config]);

  function saveCapabilities() {
    startTransition(async () => {
      const res = await updateOperationalConfigAction({
        outletId,
        dayCutoffHour,
        operationalConfig: config,
      });
      if (!res.ok) return void toast.error(res.error);
      toast.success(res.message ?? 'Saved.');
      router.refresh();
    });
  }

  function confirmApplyPreset() {
    if (!presetTarget) return;
    startTransition(async () => {
      const res = await applyArchetypePresetAction({
        outletId,
        outletType: presetTarget,
        applyChannelPreset: applyChannels,
        applyStationsPreset: applyStations,
        applySettingsDefaults: applyDefaults,
      });
      if (!res.ok) return void toast.error(res.error);
      setConfig(OUTLET_ARCHETYPES[presetTarget].config);
      if (applyDefaults) setDayCutoffHour(OUTLET_ARCHETYPES[presetTarget].settingsDefaults.dayCutoffHour);
      setPresetTarget(null);
      toast.success(res.message ?? 'Profile applied.');
      router.refresh();
    });
  }

  function toggleChannel(ch: ChannelViewRow, nextEnabled: boolean) {
    setChannels((prev) =>
      prev.map((row) => (row.code === ch.code ? { ...row, isEnabled: nextEnabled } : row)),
    );
    startTransition(async () => {
      const res = await updateOutletChannelAction({
        outletId,
        channelCode: ch.code,
        isEnabled: nextEnabled,
        displayLabel: ch.displayLabel,
        paymentTimingOverride: ch.paymentTimingOverride,
        autoApplyPackingCharges: ch.autoApplyPackingCharges,
        allowDiscounts: ch.allowDiscounts,
      });
      if (!res.ok) {
        toast.error(res.error);
        setChannels((prev) =>
          prev.map((row) => (row.code === ch.code ? { ...row, isEnabled: !nextEnabled } : row)),
        );
        return;
      }
      toast.success(res.message ?? 'Updated channel.');
      router.refresh();
    });
  }

  function updateChannelField(ch: ChannelViewRow, patch: Partial<ChannelViewRow>) {
    const prevRow = ch;
    const merged = { ...ch, ...patch };
    setChannels((prev) => prev.map((row) => (row.code === ch.code ? merged : row)));
    startTransition(async () => {
      const res = await updateOutletChannelAction({
        outletId,
        channelCode: merged.code,
        isEnabled: merged.isEnabled,
        displayLabel: merged.displayLabel,
        paymentTimingOverride: merged.paymentTimingOverride,
        autoApplyPackingCharges: merged.autoApplyPackingCharges,
        allowDiscounts: merged.allowDiscounts,
      });
      if (!res.ok) {
        setChannels((prev) => prev.map((row) => (row.code === ch.code ? prevRow : row)));
        toast.error(res.error);
        return;
      }
      toast.success(res.message ?? 'Saved channel rule.');
      router.refresh();
    });
  }

  function createProfile(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const res = await upsertTerminalProfileAction({
        outletId,
        code: pfCode,
        name: pfName,
        defaultPosMode: pfMode,
        defaultChannelCode: pfChannel || null,
        allowedRoutes: [],
        allowedStationCodes: stations.map((s) => s.code),
        posDensity: pfDensity,
        isDefault: pfDefault,
        isActive: true,
      });
      if (!res.ok) return void toast.error(res.error);
      setProfileDialogOpen(false);
      setPfCode('');
      setPfName('');
      toast.success(res.message ?? 'Terminal profile saved.');
      router.refresh();
    });
  }

  function addVirtualBrand(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const res = await upsertVirtualBrandAction({
        outletId,
        code: vbCode,
        name: vbName,
        channelCodes: ['DELIVERY', 'TAKEAWAY'],
        accentLabel: '',
      });
      if (!res.ok) return void toast.error(res.error);
      setVbName('');
      setVbCode('');
      toast.success(res.message ?? 'Saved brand.');
      router.refresh();
    });
  }

  function addHappyHour(e: React.FormEvent) {
    e.preventDefault();
    const bps = Math.round((Number(hhPct) || 0) * 100);
    startTransition(async () => {
      const res = await createHappyHourRuleAction({
        outletId,
        name: hhName,
        daysOfWeek: [1, 2, 3, 4, 5],
        startTime: hhStart,
        endTime: hhEnd,
        discountBps: Math.min(9000, Math.max(1, bps)),
        channelCodes: [],
      });
      if (!res.ok) return void toast.error(res.error);
      setHhName('');
      toast.success(res.message ?? 'Added Happy Hour.');
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <CardTitle>{activePreset.label}</CardTitle>
              <Badge variant="secondary">{activePreset.group}</Badge>
            </div>
            <CardDescription>{activePreset.description}</CardDescription>
          </div>
          <span className="text-xs text-muted-foreground">
            Presets seed defaults only—mix &amp; match any capability below.
          </span>
        </CardHeader>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">Outlet Ownership Type</CardTitle>
              <CardDescription>
                Business ownership model (separate from service format) — shapes supply chain &amp; indent defaults.
              </CardDescription>
            </div>
            <Badge variant="outline">{OWNERSHIP_PRESETS[ownershipType].shortLabel}</Badge>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="flex flex-1 flex-col gap-2 sm:max-w-md">
            <Label>Ownership Model</Label>
            <Select
              value={ownershipType}
              onValueChange={(v) => setOwnershipType(v as OwnershipType)}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {OWNERSHIP_TYPES.map((code) => (
                  <SelectItem key={code} value={code}>
                    {OWNERSHIP_PRESETS[code].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{OWNERSHIP_PRESETS[ownershipType].description}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Switch
                checked={applyOwnershipDefaults}
                onCheckedChange={setApplyOwnershipDefaults}
              />
              Apply recommended inventory defaults
            </label>
            <Button
              size="sm"
              disabled={isPending}
              onClick={() =>
                startTransition(async () => {
                  const res = await updateOutletOwnershipAction({
                    outletId,
                    ownershipType,
                    applyRecommendedDefaults: applyOwnershipDefaults,
                  });
                  if (!res.ok) return void toast.error(res.error);
                  toast.success(res.message ?? 'Ownership updated.');
                  router.refresh();
                })
              }
            >
              Save Ownership
            </Button>
          </div>
        </CardContent>
      </Card>

      <Tabs defaultValue="archetypes" className="space-y-4">
        <TabsList className="flex-wrap">
          <TabsTrigger value="archetypes">Restaurant Presets (14)</TabsTrigger>
          <TabsTrigger value="workflows">Service &amp; Kitchen</TabsTrigger>
          <TabsTrigger value="channels">Order Channels</TabsTrigger>
          <TabsTrigger value="terminals">Terminal Profiles</TabsTrigger>
          <TabsTrigger value="brands">Virtual Brands</TabsTrigger>
          <TabsTrigger value="happyhours">Happy Hours</TabsTrigger>
        </TabsList>

        <TabsContent value="archetypes">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {OUTLET_TYPE_CODES.map((code) => {
              const p = OUTLET_ARCHETYPES[code];
              const isCurrent = code === initialOutletType;
              return (
                <Card key={code} className={isCurrent ? 'border-primary' : ''}>
                  <CardHeader className="space-y-1 pb-3">
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="text-base">{p.label}</CardTitle>
                      {isCurrent && <Badge>Active</Badge>}
                    </div>
                    <p className="text-xs text-muted-foreground">{p.group}</p>
                  </CardHeader>
                  <CardContent className="flex flex-col justify-between gap-4">
                    <p className="text-sm text-muted-foreground">{p.description}</p>
                    <Button
                      size="sm"
                      variant={isCurrent ? 'outline' : 'default'}
                      onClick={() => setPresetTarget(code)}
                    >
                      {isCurrent ? 'Reset to preset defaults' : 'Preview & apply'}
                    </Button>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </TabsContent>

        <TabsContent value="workflows" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Service Flow &amp; Floor</CardTitle>
              <CardDescription>
                Runtime behavior reads these capabilities directly—never locked to a single restaurant type.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="space-y-2">
                <Label>POS Landing Mode</Label>
                <Select
                  value={config.service.defaultPosMode}
                  onValueChange={(v) =>
                    setConfig({
                      ...config,
                      service: { ...config.service, defaultPosMode: v as OperationalConfig['service']['defaultPosMode'] },
                    })
                  }
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="TABLES">Tables / Floorplan</SelectItem>
                    <SelectItem value="QUICK_ORDER">Quick Order (Fast Counter)</SelectItem>
                    <SelectItem value="ACTIVE_CHECKS">Active Checks / Tabs</SelectItem>
                    <SelectItem value="TOKEN_QUEUE">Token Queue</SelectItem>
                    <SelectItem value="DELIVERY_HUB">Delivery / Dispatch Hub</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label>Payment Timing</Label>
                <Select
                  value={config.service.paymentTiming}
                  onValueChange={(v) =>
                    setConfig({
                      ...config,
                      service: { ...config.service, paymentTiming: v as OperationalConfig['service']['paymentTiming'] },
                    })
                  }
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="PAY_FIRST">Pay First (QSR / Counter)</SelectItem>
                    <SelectItem value="PAY_LATER">Pay Later (Dine-In / Bar)</SelectItem>
                    <SelectItem value="BY_CHANNEL">Hybrid (Per Channel Rule)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label>Table Management</Label>
                <Select
                  value={config.service.tableManagementMode}
                  onValueChange={(v) =>
                    setConfig({
                      ...config,
                      service: {
                        ...config.service,
                        tableManagementMode: v as OperationalConfig['service']['tableManagementMode'],
                      },
                    })
                  }
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="OFF">Off (hide floorplan)</SelectItem>
                    <SelectItem value="SIMPLE_GRID">Simple Grid</SelectItem>
                    <SelectItem value="FULL_FLOORPLAN">Full Floorplan</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label>Order Numbering / Tokens</Label>
                <Select
                  value={config.token.numberingMode}
                  onValueChange={(v) =>
                    setConfig({
                      ...config,
                      token: { ...config.token, numberingMode: v as OperationalConfig['token']['numberingMode'] },
                    })
                  }
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ORDER_SEQ">Standard Order Sequence</SelectItem>
                    <SelectItem value="DAILY_TOKEN">Daily Token (T-01, T-02)</SelectItem>
                    <SelectItem value="HYBRID">Hybrid (Counter Tokens + Tables)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label>KOT Mode</Label>
                <Select
                  value={config.kitchen.kotMode}
                  onValueChange={(v) =>
                    setConfig({
                      ...config,
                      kitchen: { ...config.kitchen, kotMode: v as OperationalConfig['kitchen']['kotMode'] },
                    })
                  }
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="FULL">Full KOT + Kitchen Display</SelectItem>
                    <SelectItem value="KDS_ONLY">Kitchen Display Only</SelectItem>
                    <SelectItem value="OFF_DIRECT_COUNTER">Off (Direct Retail Counter)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label>Coursing (Dine-In)</Label>
                <Select
                  value={config.kitchen.coursingMode}
                  onValueChange={(v) =>
                    setConfig({
                      ...config,
                      kitchen: { ...config.kitchen, coursingMode: v as OperationalConfig['kitchen']['coursingMode'] },
                    })
                  }
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="OFF">Off</SelectItem>
                    <SelectItem value="OPTIONAL">Optional</SelectItem>
                    <SelectItem value="REQUIRED">Required (Hold &amp; Fire)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label>POS Card Density</Label>
                <Select
                  value={config.catalog.posDensity}
                  onValueChange={(v) =>
                    setConfig({
                      ...config,
                      catalog: { ...config.catalog, posDensity: v as OperationalConfig['catalog']['posDensity'] },
                    })
                  }
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="COMPACT_GRID">Compact Grid (High Speed)</SelectItem>
                    <SelectItem value="STANDARD">Standard</SelectItem>
                    <SelectItem value="VISUAL_CARDS">Visual Cards</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label>Token Prefix</Label>
                <Input
                  value={config.token.prefix}
                  maxLength={6}
                  onChange={(e) =>
                    setConfig({
                      ...config,
                      token: { ...config.token, prefix: e.target.value.toUpperCase() },
                    })
                  }
                />
              </div>

              <div className="space-y-2">
                <Label>Business Day Cutoff Hour (0–12)</Label>
                <Input
                  type="number"
                  min={0}
                  max={12}
                  value={dayCutoffHour}
                  onChange={(e) =>
                    setDayCutoffHour(Math.min(12, Math.max(0, Number(e.target.value) || 0)))
                  }
                />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Module Capabilities</CardTitle>
              <CardDescription>Turn on only the vertical tools your staff actually use.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {[
                { label: 'Open Bar Tabs', val: config.service.openTabsEnabled, set: (v: boolean) => setConfig({ ...config, service: { ...config.service, openTabsEnabled: v } }) },
                { label: 'Seat Tracking', val: config.service.seatTrackingEnabled, set: (v: boolean) => setConfig({ ...config, service: { ...config.service, seatTrackingEnabled: v } }) },
                { label: 'Extended 6-State Tables', val: config.service.tableLifecycleMode === 'EXTENDED', set: (v: boolean) => setConfig({ ...config, service: { ...config.service, tableLifecycleMode: v ? 'EXTENDED' : 'SIMPLE' } }) },
                { label: 'Token Per Channel', val: config.token.perChannel, set: (v: boolean) => setConfig({ ...config, token: { ...config.token, perChannel: v } }) },
                { label: 'Prominent Token on Bill', val: config.receipts.showTokenProminent, set: (v: boolean) => setConfig({ ...config, receipts: { ...config.receipts, showTokenProminent: v } }) },
                { label: 'Item Images in POS', val: config.catalog.showItemImagesInPos, set: (v: boolean) => setConfig({ ...config, catalog: { ...config.catalog, showItemImagesInPos: v } }) },
                { label: 'Barcode Scanning', val: config.catalog.barcodeScanningEnabled, set: (v: boolean) => setConfig({ ...config, catalog: { ...config.catalog, barcodeScanningEnabled: v } }) },
                { label: 'Weighted (Decimal) Items', val: config.catalog.weightedItemsEnabled, set: (v: boolean) => setConfig({ ...config, catalog: { ...config.catalog, weightedItemsEnabled: v } }) },
                { label: 'Happy Hour Pricing', val: config.catalog.happyHourPricingEnabled, set: (v: boolean) => setConfig({ ...config, catalog: { ...config.catalog, happyHourPricingEnabled: v } }) },
                { label: 'Advance / Custom Orders', val: config.catalog.advanceOrdersEnabled, set: (v: boolean) => setConfig({ ...config, catalog: { ...config.catalog, advanceOrdersEnabled: v } }) },
                { label: 'Virtual Brands', val: config.catalog.virtualBrandsEnabled, set: (v: boolean) => setConfig({ ...config, catalog: { ...config.catalog, virtualBrandsEnabled: v } }) },
                { label: 'Dual Tax (Goods vs Service)', val: config.taxExtras.dualTaxSupplyEnabled, set: (v: boolean) => setConfig({ ...config, taxExtras: { ...config.taxExtras, dualTaxSupplyEnabled: v } }) },
                { label: 'Table Bookings', val: config.hospitality.reservationsEnabled, set: (v: boolean) => setConfig({ ...config, hospitality: { ...config.hospitality, reservationsEnabled: v } }) },
                { label: 'Wait Queue', val: config.hospitality.waitlistEnabled, set: (v: boolean) => setConfig({ ...config, hospitality: { ...config.hospitality, waitlistEnabled: v } }) },
                { label: 'Blind Shift Close', val: config.security.blindShiftClose, set: (v: boolean) => setConfig({ ...config, security: { ...config.security, blindShiftClose: v } }) },
                { label: 'Manager PIN After KOT', val: config.security.requireManagerPinAfterKot, set: (v: boolean) => setConfig({ ...config, security: { ...config.security, requireManagerPinAfterKot: v } }) },
                { label: 'Batch Expiry Alerts', val: config.inventoryExtras.batchExpiryAlertsEnabled, set: (v: boolean) => setConfig({ ...config, inventoryExtras: { ...config.inventoryExtras, batchExpiryAlertsEnabled: v } }) },
                { label: 'KDS Audio Alerts', val: config.kitchen.kdsAudioAlert, set: (v: boolean) => setConfig({ ...config, kitchen: { ...config.kitchen, kdsAudioAlert: v } }) },
              ].map((item) => (
                <label key={item.label} className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm">
                  <span>{item.label}</span>
                  <Switch checked={item.val} onCheckedChange={item.set} />
                </label>
              ))}
            </CardContent>
          </Card>

          <Button disabled={isPending} onClick={saveCapabilities}>
            {isPending ? 'Saving…' : 'Save & sync workflow settings'}
          </Button>
        </TabsContent>

        <TabsContent value="channels">
          <Card>
            <CardHeader>
              <CardTitle>Order Channels &amp; Per-Channel Rules</CardTitle>
              <CardDescription>
                Each channel controls its own payment timing, kitchen handling hint (plate/pack), and GST supply type.
              </CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <Table className="min-w-[780px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>Channel</TableHead>
                    <TableHead className="w-[90px] text-center">Enabled</TableHead>
                    <TableHead>Payment Timing</TableHead>
                    <TableHead>Kitchen Hint</TableHead>
                    <TableHead>GST Supply</TableHead>
                    <TableHead className="w-[100px] text-center">Packing</TableHead>
                    <TableHead className="w-[100px] text-center">Discounts</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {channels.map((ch) => (
                    <TableRow key={ch.code}>
                      <TableCell>
                        <div className="font-medium">{ch.displayLabel || ch.defaultLabel}</div>
                        <div className="font-mono text-xs text-muted-foreground">{ch.code}</div>
                      </TableCell>
                      <TableCell className="text-center">
                        <Switch
                          checked={ch.isEnabled}
                          disabled={isPending}
                          onCheckedChange={(v) => toggleChannel(ch, v)}
                        />
                      </TableCell>
                      <TableCell>
                        <Select
                          value={ch.paymentTimingOverride ?? ch.basePaymentTiming}
                          onValueChange={(v) =>
                            updateChannelField(ch, {
                              paymentTimingOverride: v as ChannelViewRow['paymentTimingOverride'],
                            })
                          }
                        >
                          <SelectTrigger className="w-[140px]"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="INHERIT">Inherit Outlet</SelectItem>
                            <SelectItem value="PAY_FIRST">Pay First</SelectItem>
                            <SelectItem value="PAY_LATER">Pay Later</SelectItem>
                          </SelectContent>
                        </Select>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline">{ch.kitchenHandlingHint}</Badge>
                      </TableCell>
                      <TableCell>
                        <Badge variant={ch.taxSupplyType === 'GOODS_RETAIL' ? 'secondary' : 'outline'}>
                          {ch.taxSupplyType === 'GOODS_RETAIL' ? 'Goods (HSN)' : 'Service (5%/18%)'}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-center">
                        <Switch
                          checked={ch.autoApplyPackingCharges ?? ch.baseAutoPacking}
                          disabled={isPending}
                          onCheckedChange={(v) =>
                            updateChannelField(ch, { autoApplyPackingCharges: v })
                          }
                        />
                      </TableCell>
                      <TableCell className="text-center">
                        <Switch
                          checked={ch.allowDiscounts ?? ch.baseAllowDiscounts}
                          disabled={isPending}
                          onCheckedChange={(v) => updateChannelField(ch, { allowDiscounts: v })}
                        />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="terminals">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-4">
              <div className="space-y-1">
                <CardTitle>Terminal Profiles (Hybrid Devices)</CardTitle>
                <CardDescription>
                  Let Bar, Dining Floor, Counter QSR, and KDS terminals share one menu &amp; stock pool while booting into tailored screens.
                </CardDescription>
              </div>
              <Button size="sm" onClick={() => setProfileDialogOpen(true)}>Add Profile</Button>
            </CardHeader>
            <CardContent>
              {initialProfiles.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  No custom terminal profiles yet. All terminals use the outlet defaults above.
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Code</TableHead>
                      <TableHead>POS Mode</TableHead>
                      <TableHead>Default Channel</TableHead>
                      <TableHead>Density</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {initialProfiles.map((pf) => (
                      <TableRow key={pf.id}>
                        <TableCell className="font-medium">
                          {pf.name} {pf.isDefault && <Badge className="ml-2" variant="secondary">Default</Badge>}
                        </TableCell>
                        <TableCell className="font-mono text-xs">{pf.code}</TableCell>
                        <TableCell>{pf.defaultPosMode ?? 'Inherit'}</TableCell>
                        <TableCell>{pf.defaultChannelCode ?? 'Inherit'}</TableCell>
                        <TableCell>{pf.posDensity ?? 'Inherit'}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="brands">
          <Card>
            <CardHeader>
              <CardTitle>Cloud Kitchen Virtual Brands</CardTitle>
              <CardDescription>
                Run multiple Swiggy/Zomato/direct brands out of one outlet sharing a single inventory pool &amp; KDS.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <form onSubmit={addVirtualBrand} className="grid gap-3 sm:grid-cols-3">
                <Input required placeholder="Brand Name (e.g. Biryani Co.)" value={vbName} onChange={(e) => setVbName(e.target.value)} />
                <Input required placeholder="Code (e.g. BIRYANI_CO)" value={vbCode} onChange={(e) => setVbCode(e.target.value)} />
                <Button type="submit" disabled={isPending}>Add virtual brand</Button>
              </form>
              {initialVirtualBrands.length === 0 ? (
                <p className="py-4 text-center text-sm text-muted-foreground">No virtual brands added yet.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Code</TableHead>
                      <TableHead>Channels</TableHead>
                      <TableHead className="w-[90px] text-center">Active</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {initialVirtualBrands.map((b) => (
                      <TableRow key={b.id}>
                        <TableCell className="font-medium">{b.name}</TableCell>
                        <TableCell className="font-mono text-xs">{b.code}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{b.channelCodes.join(', ')}</TableCell>
                        <TableCell className="text-center">
                          <Switch
                            checked={b.isActive}
                            onCheckedChange={(v) =>
                              startTransition(async () => {
                                const res = await toggleVirtualBrandAction(outletId, b.id, v);
                                if (!res.ok) return void toast.error(res.error);
                                router.refresh();
                              })
                            }
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="happyhours">
          <Card>
            <CardHeader>
              <CardTitle>Happy Hour Rules</CardTitle>
              <CardDescription>
                Time-window pricing rules (IST, supports overnight windows like 22:00–02:00) synced to POS terminals.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <form onSubmit={addHappyHour} className="grid gap-3 sm:grid-cols-5">
                <Input required placeholder="Rule Name (e.g. Sunset 20%)" value={hhName} onChange={(e) => setHhName(e.target.value)} className="sm:col-span-2" />
                <Input type="time" value={hhStart} onChange={(e) => setHhStart(e.target.value)} />
                <Input type="time" value={hhEnd} onChange={(e) => setHhEnd(e.target.value)} />
                <div className="flex gap-2">
                  <Input type="number" min={1} max={90} value={hhPct} onChange={(e) => setHhPct(e.target.value)} aria-label="Discount percent" />
                  <Button type="submit" disabled={isPending}>Add</Button>
                </div>
              </form>
              {initialHappyHours.length === 0 ? (
                <p className="py-4 text-center text-sm text-muted-foreground">No Happy Hour rules yet.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Rule</TableHead>
                      <TableHead>Window (IST)</TableHead>
                      <TableHead>Discount</TableHead>
                      <TableHead className="w-[90px] text-center">Active</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {initialHappyHours.map((h) => (
                      <TableRow key={h.id}>
                        <TableCell className="font-medium">{h.name}</TableCell>
                        <TableCell className="font-mono text-xs">{h.startTime}–{h.endTime}</TableCell>
                        <TableCell>{(h.discountBps / 100).toFixed(0)}% off</TableCell>
                        <TableCell className="text-center">
                          <Switch
                            checked={h.isActive}
                            onCheckedChange={(v) =>
                              startTransition(async () => {
                                const res = await toggleHappyHourRuleAction(outletId, h.id, v);
                                if (!res.ok) return void toast.error(res.error);
                                router.refresh();
                              })
                            }
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Dialog open={presetTarget !== null} onOpenChange={(o) => !o && setPresetTarget(null)}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>
              Apply “{presetTarget ? OUTLET_ARCHETYPES[presetTarget].label : ''}” preset?
            </DialogTitle>
            <DialogDescription>
              Your menu items, tables, orders, customers, and GST invoices are never deleted.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            {presetDiff.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No workflow differences detected from your current configuration.
              </p>
            ) : (
              <div className="max-h-56 overflow-y-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Setting</TableHead>
                      <TableHead>Current</TableHead>
                      <TableHead>Proposed</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {presetDiff.map((row) => (
                      <TableRow key={row.path}>
                        <TableCell className="text-sm font-medium">{row.label}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{row.from}</TableCell>
                        <TableCell className="text-xs font-medium">{row.to}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}

            <div className="space-y-2">
              <label className="flex items-center justify-between text-sm">
                <span>Apply recommended order channels</span>
                <Switch checked={applyChannels} onCheckedChange={setApplyChannels} />
              </label>
              <label className="flex items-center justify-between text-sm">
                <span>Seed missing kitchen stations</span>
                <Switch checked={applyStations} onCheckedChange={setApplyStations} />
              </label>
              <label className="flex items-center justify-between text-sm">
                <span>Apply tax pricing, auto-print, KDS &amp; cutoff defaults</span>
                <Switch checked={applyDefaults} onCheckedChange={setApplyDefaults} />
              </label>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPresetTarget(null)}>Cancel</Button>
            <Button disabled={isPending} onClick={confirmApplyPreset}>
              {isPending ? 'Applying…' : 'Apply & sync to POS'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={profileDialogOpen} onOpenChange={setProfileDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New Terminal Profile</DialogTitle>
            <DialogDescription>
              Assign this profile on any paired Master or Node terminal inside Settings.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={createProfile} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>Profile Name</Label>
                <Input required placeholder="e.g. Bar Counter" value={pfName} onChange={(e) => setPfName(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>Code</Label>
                <Input required placeholder="e.g. BAR_COUNTER" value={pfCode} onChange={(e) => setPfCode(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>Default POS Mode</Label>
                <Select value={pfMode} onValueChange={(v) => setPfMode(v as typeof pfMode)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="TABLES">Tables / Floorplan</SelectItem>
                    <SelectItem value="QUICK_ORDER">Quick Order</SelectItem>
                    <SelectItem value="ACTIVE_CHECKS">Active Checks</SelectItem>
                    <SelectItem value="TOKEN_QUEUE">Token Queue</SelectItem>
                    <SelectItem value="DELIVERY_HUB">Delivery Hub</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Default Channel</Label>
                <Select value={pfChannel} onValueChange={setPfChannel}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {channels.filter((c) => c.isEnabled).map((c) => (
                      <SelectItem key={c.code} value={c.code}>
                        {c.displayLabel || c.defaultLabel}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Card Density</Label>
                <Select value={pfDensity} onValueChange={(v) => setPfDensity(v as typeof pfDensity)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="COMPACT_GRID">Compact Grid</SelectItem>
                    <SelectItem value="STANDARD">Standard</SelectItem>
                    <SelectItem value="VISUAL_CARDS">Visual Cards</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <label className="flex items-center justify-between self-end rounded-md border p-2.5 text-sm">
                <span>Default for new terminals</span>
                <Switch checked={pfDefault} onCheckedChange={setPfDefault} />
              </label>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setProfileDialogOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={isPending}>Save profile</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
