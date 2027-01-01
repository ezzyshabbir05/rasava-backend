import { z } from 'zod';

/**
 * Canonical restaurant archetypes.
 * IMPORTANT: `outlet_type` is ONLY a preset selector & reporting/UX label — runtime code
 * MUST read resolved `operational_config` capabilities and `order_channels` rules instead
 * of branching on `outlet_type`.
 */
export const OUTLET_TYPE_CODES = [
  'FINE_DINING',
  'DINE_IN',
  'DHABA_FAMILY',
  'BUFFET',
  'QSR',
  'CAFE',
  'BAKERY',
  'SWEET_SHOP_MITHAI',
  'DESSERT_ICE_CREAM',
  'BAR',
  'CLOUD_KITCHEN',
  'FOOD_TRUCK_KIOSK',
  'FOOD_COURT',
  'CATERING_BANQUET',
] as const;

export type OutletTypeCode = (typeof OUTLET_TYPE_CODES)[number];

export const courseDefSchema = z.object({
  code: z.string().trim().min(1).max(16),
  label: z.string().trim().min(1).max(32),
  sortOrder: z.number().int().min(0).max(50),
  defaultHold: z.boolean(),
});

export type CourseDef = z.infer<typeof courseDefSchema>;

export const serviceConfigSchema = z.object({
  defaultPosMode: z.enum(['TABLES', 'QUICK_ORDER', 'ACTIVE_CHECKS', 'TOKEN_QUEUE', 'DELIVERY_HUB']),
  paymentTiming: z.enum(['PAY_FIRST', 'PAY_LATER', 'BY_CHANNEL']),
  tableManagementMode: z.enum(['OFF', 'SIMPLE_GRID', 'FULL_FLOORPLAN']),
  tableLifecycleMode: z.enum(['SIMPLE', 'EXTENDED']),
  tableIdleAlertMinutes: z.number().int().min(0).max(360),
  seatTrackingEnabled: z.boolean(),
  coversPromptMode: z.enum(['OFF', 'OPTIONAL', 'REQUIRED']),
  openTabsEnabled: z.boolean(),
  tabIdPrompt: z.enum(['NAME', 'PHONE', 'CARD_LAST4', 'TABLE_OR_NAME']),
  allowMergeTransferSplit: z.boolean(),
  allowHoldOrders: z.boolean(),
});

export const tokenConfigSchema = z.object({
  numberingMode: z.enum(['ORDER_SEQ', 'DAILY_TOKEN', 'HYBRID']),
  prefix: z.string().trim().max(6),
  dailyReset: z.boolean(),
  startNumber: z.number().int().min(1).max(9999),
  perChannel: z.boolean(),
  displayEnabled: z.boolean(),
});

export const kitchenConfigSchema = z.object({
  kotMode: z.enum(['FULL', 'KDS_ONLY', 'OFF_DIRECT_COUNTER']),
  kotGrouping: z.enum(['BY_STATION', 'CONSOLIDATED', 'PER_ITEM']),
  kotPrintOnModify: z.enum(['DELTA_ONLY', 'REVISED_FULL', 'OFF']),
  kotShowWaiter: z.boolean(),
  kotShowOrderType: z.boolean(),
  kotShowShortcode: z.boolean(),
  kotShowPrepTime: z.boolean(),
  coursingMode: z.enum(['OFF', 'OPTIONAL', 'REQUIRED']),
  coursingModeQuick: z.enum(['OFF', 'OPTIONAL', 'REQUIRED']),
  courses: z.array(courseDefSchema).max(12),
  kdsAudioAlert: z.boolean(),
  kdsBumpMarksTokenReady: z.boolean(),
});

export const catalogConfigSchema = z.object({
  posDensity: z.enum(['COMPACT_GRID', 'STANDARD', 'VISUAL_CARDS']),
  showItemImagesInPos: z.boolean(),
  shortcodeEntryEnabled: z.boolean(),
  barcodeScanningEnabled: z.boolean(),
  weightedItemsEnabled: z.boolean(),
  allowOpenPriceItems: z.boolean(),
  modifiersPromptMode: z.enum(['AUTO_CONVERSATIONAL', 'MANUAL_TAP']),
  happyHourPricingEnabled: z.boolean(),
  assortedBoxEnabled: z.boolean(),
  advanceOrdersEnabled: z.boolean(),
  advanceDepositPct: z.number().int().min(0).max(100),
  buffetPaxPricingEnabled: z.boolean(),
  virtualBrandsEnabled: z.boolean(),
});

export const taxExtrasConfigSchema = z.object({
  dualTaxSupplyEnabled: z.boolean(),
  liquorVatEnabled: z.boolean(),
  b2bGstinPrompt: z.boolean(),
  splitBillModes: z.array(z.enum(['EVEN', 'BY_ITEM', 'BY_SEAT', 'BY_AMOUNT'])).min(1),
});

export const receiptsConfigSchema = z.object({
  showTokenProminent: z.boolean(),
  showCoversAndWaiter: z.boolean(),
  showOrderType: z.boolean(),
  showSavings: z.boolean(),
  ebillMode: z.enum(['OFF', 'PROMPT', 'AUTO_IF_PHONE']),
  quickCashDenominations: z.array(z.number().int().positive()).max(8),
  tipPromptEnabled: z.boolean(),
  tipPresetsPct: z.array(z.number().int().min(1).max(50)).max(6),
});

export const hospitalityConfigSchema = z.object({
  reservationsEnabled: z.boolean(),
  waitlistEnabled: z.boolean(),
  defaultTurnTimeMinutes: z.number().int().min(15).max(360),
  guestCaptureMode: z.enum(['OFF', 'OPTIONAL', 'PROMPT_PHONE', 'REQUIRED_PHONE']),
});

export const securityConfigSchema = z.object({
  requireDiscountReason: z.boolean(),
  requireOpenPricePin: z.boolean(),
  requireManagerPinAfterKot: z.boolean(),
  maxReprintsBeforePin: z.number().int().min(0).max(20),
  blindShiftClose: z.boolean(),
  autoLockIdleSeconds: z.number().int().min(0).max(3600),
});

export const inventoryExtrasConfigSchema = z.object({
  batchExpiryAlertsEnabled: z.boolean(),
  expiryWarnDays: z.number().int().min(1).max(90),
  liquorPegTrackingEnabled: z.boolean(),
});

export const labelsConfigSchema = z.object({
  tables: z.string().trim().max(24).optional(),
  orders: z.string().trim().max(24).optional(),
  kots: z.string().trim().max(24).optional(),
  dineIn: z.string().trim().max(24).optional(),
});

export const operationalConfigSchema = z.object({
  schemaVersion: z.literal(1),
  service: serviceConfigSchema,
  token: tokenConfigSchema,
  kitchen: kitchenConfigSchema,
  catalog: catalogConfigSchema,
  taxExtras: taxExtrasConfigSchema,
  receipts: receiptsConfigSchema,
  hospitality: hospitalityConfigSchema,
  security: securityConfigSchema,
  inventoryExtras: inventoryExtrasConfigSchema,
  labels: labelsConfigSchema,
});

export type OperationalConfig = z.infer<typeof operationalConfigSchema>;

export const BASE_OPERATIONAL_CONFIG: OperationalConfig = {
  schemaVersion: 1,
  service: {
    defaultPosMode: 'TABLES',
    paymentTiming: 'PAY_LATER',
    tableManagementMode: 'FULL_FLOORPLAN',
    tableLifecycleMode: 'SIMPLE',
    tableIdleAlertMinutes: 90,
    seatTrackingEnabled: false,
    coversPromptMode: 'OFF',
    openTabsEnabled: false,
    tabIdPrompt: 'NAME',
    allowMergeTransferSplit: true,
    allowHoldOrders: true,
  },
  token: {
    numberingMode: 'ORDER_SEQ',
    prefix: 'T',
    dailyReset: true,
    startNumber: 1,
    perChannel: false,
    displayEnabled: false,
  },
  kitchen: {
    kotMode: 'FULL',
    kotGrouping: 'BY_STATION',
    kotPrintOnModify: 'DELTA_ONLY',
    kotShowWaiter: true,
    kotShowOrderType: true,
    kotShowShortcode: false,
    kotShowPrepTime: false,
    coursingMode: 'OFF',
    coursingModeQuick: 'OFF',
    courses: [],
    kdsAudioAlert: true,
    kdsBumpMarksTokenReady: true,
  },
  catalog: {
    posDensity: 'STANDARD',
    showItemImagesInPos: false,
    shortcodeEntryEnabled: true,
    barcodeScanningEnabled: false,
    weightedItemsEnabled: false,
    allowOpenPriceItems: false,
    modifiersPromptMode: 'MANUAL_TAP',
    happyHourPricingEnabled: false,
    assortedBoxEnabled: false,
    advanceOrdersEnabled: false,
    advanceDepositPct: 50,
    buffetPaxPricingEnabled: false,
    virtualBrandsEnabled: false,
  },
  taxExtras: {
    dualTaxSupplyEnabled: false,
    liquorVatEnabled: false,
    b2bGstinPrompt: false,
    splitBillModes: ['EVEN', 'BY_ITEM'],
  },
  receipts: {
    showTokenProminent: false,
    showCoversAndWaiter: true,
    showOrderType: true,
    showSavings: false,
    ebillMode: 'OFF',
    quickCashDenominations: [50, 100, 200, 500, 2000],
    tipPromptEnabled: false,
    tipPresetsPct: [5, 10, 15],
  },
  hospitality: {
    reservationsEnabled: true,
    waitlistEnabled: true,
    defaultTurnTimeMinutes: 60,
    guestCaptureMode: 'OPTIONAL',
  },
  security: {
    requireDiscountReason: false,
    requireOpenPricePin: true,
    requireManagerPinAfterKot: false,
    maxReprintsBeforePin: 3,
    blindShiftClose: false,
    autoLockIdleSeconds: 0,
  },
  inventoryExtras: {
    batchExpiryAlertsEnabled: false,
    expiryWarnDays: 3,
    liquorPegTrackingEnabled: false,
  },
  labels: {},
};

export interface ChannelTemplate {
  code: string;
  label: string;
  requiresTable: boolean;
  requiresAddress: boolean;
  requiresPhone: boolean;
  requiresRider: boolean;
  paymentTimingOverride: 'INHERIT' | 'PAY_FIRST' | 'PAY_LATER';
  kitchenHandlingHint: 'NONE' | 'PLATE' | 'PACK' | 'PICKUP' | 'DISPATCH';
  taxSupplyType: 'RESTAURANT_SERVICE' | 'GOODS_RETAIL';
  autoApplyPackingCharges: boolean;
  channelShortPrefix: string;
  allowDiscounts: boolean;
  displayOrder: number;
}

export const CHANNEL_TEMPLATES: Record<string, ChannelTemplate> = {
  DINE_IN: {
    code: 'DINE_IN',
    label: 'Dine-In',
    requiresTable: true,
    requiresAddress: false,
    requiresPhone: false,
    requiresRider: false,
    paymentTimingOverride: 'PAY_LATER',
    kitchenHandlingHint: 'PLATE',
    taxSupplyType: 'RESTAURANT_SERVICE',
    autoApplyPackingCharges: false,
    channelShortPrefix: 'D',
    allowDiscounts: true,
    displayOrder: 1,
  },
  COUNTER: {
    code: 'COUNTER',
    label: 'Counter',
    requiresTable: false,
    requiresAddress: false,
    requiresPhone: false,
    requiresRider: false,
    paymentTimingOverride: 'PAY_FIRST',
    kitchenHandlingHint: 'PICKUP',
    taxSupplyType: 'RESTAURANT_SERVICE',
    autoApplyPackingCharges: false,
    channelShortPrefix: 'C',
    allowDiscounts: true,
    displayOrder: 2,
  },
  TAKEAWAY: {
    code: 'TAKEAWAY',
    label: 'Takeaway',
    requiresTable: false,
    requiresAddress: false,
    requiresPhone: false,
    requiresRider: false,
    paymentTimingOverride: 'PAY_FIRST',
    kitchenHandlingHint: 'PACK',
    taxSupplyType: 'RESTAURANT_SERVICE',
    autoApplyPackingCharges: true,
    channelShortPrefix: 'T',
    allowDiscounts: true,
    displayOrder: 3,
  },
  DELIVERY: {
    code: 'DELIVERY',
    label: 'Delivery',
    requiresTable: false,
    requiresAddress: true,
    requiresPhone: true,
    requiresRider: true,
    paymentTimingOverride: 'INHERIT',
    kitchenHandlingHint: 'DISPATCH',
    taxSupplyType: 'RESTAURANT_SERVICE',
    autoApplyPackingCharges: true,
    channelShortPrefix: 'DL',
    allowDiscounts: true,
    displayOrder: 4,
  },
  BAR_TAB: {
    code: 'BAR_TAB',
    label: 'Bar Tab',
    requiresTable: false,
    requiresAddress: false,
    requiresPhone: false,
    requiresRider: false,
    paymentTimingOverride: 'PAY_LATER',
    kitchenHandlingHint: 'PLATE',
    taxSupplyType: 'RESTAURANT_SERVICE',
    autoApplyPackingCharges: false,
    channelShortPrefix: 'B',
    allowDiscounts: true,
    displayOrder: 5,
  },
  RETAIL_COUNTER: {
    code: 'RETAIL_COUNTER',
    label: 'Retail Counter',
    requiresTable: false,
    requiresAddress: false,
    requiresPhone: false,
    requiresRider: false,
    paymentTimingOverride: 'PAY_FIRST',
    kitchenHandlingHint: 'PACK',
    taxSupplyType: 'GOODS_RETAIL',
    autoApplyPackingCharges: false,
    channelShortPrefix: 'R',
    allowDiscounts: true,
    displayOrder: 6,
  },
  CATERING: {
    code: 'CATERING',
    label: 'Catering / Bulk',
    requiresTable: false,
    requiresAddress: true,
    requiresPhone: true,
    requiresRider: false,
    paymentTimingOverride: 'PAY_LATER',
    kitchenHandlingHint: 'PACK',
    taxSupplyType: 'RESTAURANT_SERVICE',
    autoApplyPackingCharges: true,
    channelShortPrefix: 'CT',
    allowDiscounts: true,
    displayOrder: 7,
  },
  AGGREGATOR_SWIGGY: {
    code: 'AGGREGATOR_SWIGGY',
    label: 'Swiggy',
    requiresTable: false,
    requiresAddress: false,
    requiresPhone: false,
    requiresRider: true,
    paymentTimingOverride: 'PAY_FIRST',
    kitchenHandlingHint: 'DISPATCH',
    taxSupplyType: 'RESTAURANT_SERVICE',
    autoApplyPackingCharges: true,
    channelShortPrefix: 'SW',
    allowDiscounts: false,
    displayOrder: 8,
  },
  AGGREGATOR_ZOMATO: {
    code: 'AGGREGATOR_ZOMATO',
    label: 'Zomato',
    requiresTable: false,
    requiresAddress: false,
    requiresPhone: false,
    requiresRider: true,
    paymentTimingOverride: 'PAY_FIRST',
    kitchenHandlingHint: 'DISPATCH',
    taxSupplyType: 'RESTAURANT_SERVICE',
    autoApplyPackingCharges: true,
    channelShortPrefix: 'ZM',
    allowDiscounts: false,
    displayOrder: 9,
  },
};

export interface ArchetypePreset {
  code: OutletTypeCode;
  label: string;
  group: 'Table Service' | 'Counter & Fast' | 'Hybrid / Retail-F&B' | 'Nightlife' | 'Off-Premise & Events';
  description: string;
  enabledChannels: string[];
  stations: Array<{ code: string; name: string }>;
  cookingNotes: string[];
  settingsDefaults: {
    taxPricingMode: 'INCLUSIVE' | 'EXCLUSIVE';
    autoPrintBill: boolean;
    autoPrintKot: boolean;
    inventoryMode: 'DISABLED' | 'SIMPLE_STOCK' | 'TRACKED';
    autoUnavailableOnZeroStock: boolean;
    kdsWarningMinutes: number;
    kdsOverdueMinutes: number;
    receiptShowHsn: boolean;
    dayCutoffHour: number;
  };
  config: OperationalConfig;
}

type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Array<infer U>
    ? Array<U>
    : T[K] extends object
      ? DeepPartial<T[K]>
      : T[K];
};

function mergeConfig(base: OperationalConfig, patch?: DeepPartial<OperationalConfig>): OperationalConfig {
  if (!patch) return structuredClone(base);
  return {
    schemaVersion: 1,
    service: { ...base.service, ...(patch.service ?? {}) },
    token: { ...base.token, ...(patch.token ?? {}) },
    kitchen: {
      ...base.kitchen,
      ...(patch.kitchen ?? {}),
      courses: patch.kitchen?.courses ?? base.kitchen.courses,
    },
    catalog: { ...base.catalog, ...(patch.catalog ?? {}) },
    taxExtras: {
      ...base.taxExtras,
      ...(patch.taxExtras ?? {}),
      splitBillModes: patch.taxExtras?.splitBillModes ?? base.taxExtras.splitBillModes,
    },
    receipts: {
      ...base.receipts,
      ...(patch.receipts ?? {}),
      quickCashDenominations: patch.receipts?.quickCashDenominations ?? base.receipts.quickCashDenominations,
      tipPresetsPct: patch.receipts?.tipPresetsPct ?? base.receipts.tipPresetsPct,
    },
    hospitality: { ...base.hospitality, ...(patch.hospitality ?? {}) },
    security: { ...base.security, ...(patch.security ?? {}) },
    inventoryExtras: { ...base.inventoryExtras, ...(patch.inventoryExtras ?? {}) },
    labels: { ...base.labels, ...(patch.labels ?? {}) },
  };
}

const DEFAULT_COURSES: CourseDef[] = [
  { code: 'STARTERS', label: 'Starters', sortOrder: 1, defaultHold: false },
  { code: 'MAINS', label: 'Mains', sortOrder: 2, defaultHold: true },
  { code: 'DESSERTS', label: 'Desserts', sortOrder: 3, defaultHold: true },
];

export const OUTLET_ARCHETYPES: Record<OutletTypeCode, ArchetypePreset> = {
  FINE_DINING: {
    code: 'FINE_DINING',
    label: 'Fine Dining',
    group: 'Table Service',
    description: 'Full floorplan, seat tracking, mandatory coursing (Hold/Fire), covers, and table lifecycle.',
    enabledChannels: ['DINE_IN', 'TAKEAWAY'],
    stations: [
      { code: 'MAIN', name: 'Main Kitchen' },
      { code: 'TANDOOR', name: 'Tandoor' },
      { code: 'BAR', name: 'Bar & Beverages' },
      { code: 'COLD', name: 'Cold / Garde Manger' },
      { code: 'DESSERT', name: 'Desserts' },
    ],
    cookingNotes: ['Jain', 'No Onion / Garlic', 'Gluten Free', 'Nut Allergy', 'Less Spicy', 'Chef Special'],
    settingsDefaults: {
      taxPricingMode: 'EXCLUSIVE',
      autoPrintBill: false,
      autoPrintKot: true,
      inventoryMode: 'TRACKED',
      autoUnavailableOnZeroStock: false,
      kdsWarningMinutes: 12,
      kdsOverdueMinutes: 25,
      receiptShowHsn: false,
      dayCutoffHour: 4,
    },
    config: mergeConfig(BASE_OPERATIONAL_CONFIG, {
      service: {
        defaultPosMode: 'TABLES',
        paymentTiming: 'PAY_LATER',
        tableManagementMode: 'FULL_FLOORPLAN',
        tableLifecycleMode: 'EXTENDED',
        tableIdleAlertMinutes: 120,
        seatTrackingEnabled: true,
        coversPromptMode: 'REQUIRED',
      },
      kitchen: {
        kotMode: 'FULL',
        coursingMode: 'REQUIRED',
        courses: DEFAULT_COURSES,
        kotShowWaiter: true,
      },
      taxExtras: { splitBillModes: ['EVEN', 'BY_ITEM', 'BY_SEAT', 'BY_AMOUNT'] },
      receipts: { showCoversAndWaiter: true, tipPromptEnabled: true },
      hospitality: { reservationsEnabled: true, waitlistEnabled: true, defaultTurnTimeMinutes: 90 },
      security: { requireManagerPinAfterKot: true, blindShiftClose: true, requireDiscountReason: true },
    }),
  },

  DINE_IN: {
    code: 'DINE_IN',
    label: 'Casual Dine-In',
    group: 'Table Service',
    description: 'Balanced table service with takeaway & delivery support, optional coursing, and quick bill splitting.',
    enabledChannels: ['DINE_IN', 'TAKEAWAY', 'DELIVERY'],
    stations: [
      { code: 'MAIN', name: 'Main Kitchen' },
      { code: 'TANDOOR', name: 'Tandoor' },
      { code: 'BAR', name: 'Bar & Beverages' },
      { code: 'DESSERT', name: 'Desserts' },
    ],
    cookingNotes: ['Jain', 'No Onion / Garlic', 'Less Spicy', 'Extra Spicy', 'No Sugar', 'Kids Mild'],
    settingsDefaults: {
      taxPricingMode: 'EXCLUSIVE',
      autoPrintBill: false,
      autoPrintKot: true,
      inventoryMode: 'DISABLED',
      autoUnavailableOnZeroStock: false,
      kdsWarningMinutes: 10,
      kdsOverdueMinutes: 20,
      receiptShowHsn: false,
      dayCutoffHour: 4,
    },
    config: mergeConfig(BASE_OPERATIONAL_CONFIG, {
      service: {
        defaultPosMode: 'TABLES',
        paymentTiming: 'PAY_LATER',
        tableManagementMode: 'FULL_FLOORPLAN',
        tableLifecycleMode: 'SIMPLE',
        coversPromptMode: 'OPTIONAL',
      },
      kitchen: { coursingMode: 'OPTIONAL', courses: DEFAULT_COURSES },
    }),
  },

  DHABA_FAMILY: {
    code: 'DHABA_FAMILY',
    label: 'Dhaba / Family Restaurant',
    group: 'Table Service',
    description: 'Simple fast table grid with shortcode punching, quick cash buttons, and minimal setup clutter.',
    enabledChannels: ['DINE_IN', 'TAKEAWAY', 'DELIVERY'],
    stations: [
      { code: 'MAIN', name: 'Main Kitchen' },
      { code: 'TANDOOR', name: 'Tandoor' },
    ],
    cookingNotes: ['Jain', 'Desi Ghee', 'Less Spicy', 'Extra Spicy', 'No Butter', 'Extra Onion'],
    settingsDefaults: {
      taxPricingMode: 'EXCLUSIVE',
      autoPrintBill: false,
      autoPrintKot: true,
      inventoryMode: 'DISABLED',
      autoUnavailableOnZeroStock: false,
      kdsWarningMinutes: 12,
      kdsOverdueMinutes: 25,
      receiptShowHsn: false,
      dayCutoffHour: 4,
    },
    config: mergeConfig(BASE_OPERATIONAL_CONFIG, {
      service: {
        defaultPosMode: 'TABLES',
        paymentTiming: 'PAY_LATER',
        tableManagementMode: 'SIMPLE_GRID',
        tableLifecycleMode: 'SIMPLE',
      },
      catalog: { posDensity: 'COMPACT_GRID', shortcodeEntryEnabled: true, showItemImagesInPos: false },
      hospitality: { reservationsEnabled: false, waitlistEnabled: false, guestCaptureMode: 'OFF' },
    }),
  },

  BUFFET: {
    code: 'BUFFET',
    label: 'Buffet / All-You-Can-Eat',
    group: 'Table Service',
    description: 'Mandatory guest cover count, per-head pax pricing templates, and live-counter/bar add-on billing.',
    enabledChannels: ['DINE_IN'],
    stations: [
      { code: 'LIVE', name: 'Live Counter' },
      { code: 'BAR', name: 'Bar & Beverages' },
      { code: 'DESSERT', name: 'Desserts' },
    ],
    cookingNotes: ['Jain', 'Kids Cover', 'No Ice', 'Less Sugar'],
    settingsDefaults: {
      taxPricingMode: 'EXCLUSIVE',
      autoPrintBill: false,
      autoPrintKot: true,
      inventoryMode: 'TRACKED',
      autoUnavailableOnZeroStock: false,
      kdsWarningMinutes: 10,
      kdsOverdueMinutes: 20,
      receiptShowHsn: false,
      dayCutoffHour: 4,
    },
    config: mergeConfig(BASE_OPERATIONAL_CONFIG, {
      service: {
        defaultPosMode: 'TABLES',
        paymentTiming: 'PAY_LATER',
        tableManagementMode: 'FULL_FLOORPLAN',
        coversPromptMode: 'REQUIRED',
      },
      catalog: { buffetPaxPricingEnabled: true, shortcodeEntryEnabled: false },
      hospitality: { reservationsEnabled: true, waitlistEnabled: true, defaultTurnTimeMinutes: 90 },
    }),
  },

  QSR: {
    code: 'QSR',
    label: 'Quick Service (QSR)',
    group: 'Counter & Fast',
    description: 'Pay-first rapid counter billing, compact grid, shortcode entry, daily token numbers, and no table clutter.',
    enabledChannels: ['COUNTER', 'TAKEAWAY', 'DELIVERY'],
    stations: [
      { code: 'FRY', name: 'Fryer / Sides' },
      { code: 'GRILL', name: 'Grill / Main' },
      { code: 'BEVERAGE', name: 'Beverages' },
      { code: 'PACK', name: 'Packing' },
    ],
    cookingNotes: ['No Onion', 'Extra Cheese', 'Extra Spicy', 'No Ice', 'Pack Separately'],
    settingsDefaults: {
      taxPricingMode: 'INCLUSIVE',
      autoPrintBill: true,
      autoPrintKot: true,
      inventoryMode: 'SIMPLE_STOCK',
      autoUnavailableOnZeroStock: true,
      kdsWarningMinutes: 5,
      kdsOverdueMinutes: 10,
      receiptShowHsn: false,
      dayCutoffHour: 4,
    },
    config: mergeConfig(BASE_OPERATIONAL_CONFIG, {
      service: {
        defaultPosMode: 'QUICK_ORDER',
        paymentTiming: 'PAY_FIRST',
        tableManagementMode: 'OFF',
        allowMergeTransferSplit: false,
      },
      token: { numberingMode: 'DAILY_TOKEN', prefix: 'T', dailyReset: true, perChannel: true, displayEnabled: true },
      kitchen: { kotMode: 'KDS_ONLY', kotShowShortcode: true, kdsBumpMarksTokenReady: true },
      catalog: { posDensity: 'COMPACT_GRID', showItemImagesInPos: false, shortcodeEntryEnabled: true },
      receipts: { showTokenProminent: true, showCoversAndWaiter: false },
      hospitality: { reservationsEnabled: false, waitlistEnabled: false, guestCaptureMode: 'OPTIONAL' },
      labels: { orders: 'Token Queue', kots: 'Kitchen Display' },
    }),
  },

  CAFE: {
    code: 'CAFE',
    label: 'Cafe / Coffee Shop',
    group: 'Counter & Fast',
    description: 'Hybrid counter pay-first & dine-in pay-later, conversational drink modifiers, and visual menu cards.',
    enabledChannels: ['COUNTER', 'DINE_IN', 'TAKEAWAY', 'DELIVERY'],
    stations: [
      { code: 'ESPRESSO', name: 'Espresso Bar' },
      { code: 'BAKERY', name: 'Bakery / Warm' },
      { code: 'KITCHEN', name: 'Cafe Kitchen' },
    ],
    cookingNotes: ['Oat Milk', 'Almond Milk', 'Less Sugar', 'No Sugar', 'Extra Hot', 'Decaf', 'Extra Shot'],
    settingsDefaults: {
      taxPricingMode: 'INCLUSIVE',
      autoPrintBill: false,
      autoPrintKot: true,
      inventoryMode: 'SIMPLE_STOCK',
      autoUnavailableOnZeroStock: true,
      kdsWarningMinutes: 6,
      kdsOverdueMinutes: 12,
      receiptShowHsn: false,
      dayCutoffHour: 4,
    },
    config: mergeConfig(BASE_OPERATIONAL_CONFIG, {
      service: {
        defaultPosMode: 'QUICK_ORDER',
        paymentTiming: 'BY_CHANNEL',
        tableManagementMode: 'SIMPLE_GRID',
      },
      token: { numberingMode: 'HYBRID', prefix: 'C', dailyReset: true, displayEnabled: false },
      catalog: {
        posDensity: 'VISUAL_CARDS',
        showItemImagesInPos: true,
        modifiersPromptMode: 'AUTO_CONVERSATIONAL',
        barcodeScanningEnabled: true,
      },
      receipts: { showTokenProminent: true, tipPromptEnabled: true },
      hospitality: { reservationsEnabled: false, waitlistEnabled: false },
      inventoryExtras: { batchExpiryAlertsEnabled: true, expiryWarnDays: 2 },
    }),
  },

  BAKERY: {
    code: 'BAKERY',
    label: 'Bakery & Patisserie',
    group: 'Hybrid / Retail-F&B',
    description: 'Weighted items, barcodes, advance custom cake orders with deposit, expiry alerts, and retail vs. cafe GST.',
    enabledChannels: ['RETAIL_COUNTER', 'TAKEAWAY', 'DELIVERY', 'CATERING'],
    stations: [
      { code: 'BAKERY', name: 'Oven / Warm' },
      { code: 'CAKE_DESK', name: 'Cake Counter' },
    ],
    cookingNotes: ['Eggless', 'Write Message', 'No Cream', 'Cut in Pieces', 'Gift Box'],
    settingsDefaults: {
      taxPricingMode: 'INCLUSIVE',
      autoPrintBill: true,
      autoPrintKot: false,
      inventoryMode: 'SIMPLE_STOCK',
      autoUnavailableOnZeroStock: true,
      kdsWarningMinutes: 10,
      kdsOverdueMinutes: 20,
      receiptShowHsn: true,
      dayCutoffHour: 4,
    },
    config: mergeConfig(BASE_OPERATIONAL_CONFIG, {
      service: {
        defaultPosMode: 'QUICK_ORDER',
        paymentTiming: 'PAY_FIRST',
        tableManagementMode: 'OFF',
        allowMergeTransferSplit: false,
      },
      kitchen: { kotMode: 'OFF_DIRECT_COUNTER' },
      catalog: {
        posDensity: 'STANDARD',
        showItemImagesInPos: true,
        barcodeScanningEnabled: true,
        weightedItemsEnabled: true,
        advanceOrdersEnabled: true,
        advanceDepositPct: 50,
      },
      taxExtras: { dualTaxSupplyEnabled: true },
      hospitality: { reservationsEnabled: false, waitlistEnabled: false },
      inventoryExtras: { batchExpiryAlertsEnabled: true, expiryWarnDays: 2 },
    }),
  },

  SWEET_SHOP_MITHAI: {
    code: 'SWEET_SHOP_MITHAI',
    label: 'Sweet Shop / Mithai',
    group: 'Hybrid / Retail-F&B',
    description: 'Fast festive billing, weight/kg quantities, barcode boxes, assorted box support, expiry alerts & dual GST.',
    enabledChannels: ['RETAIL_COUNTER', 'TAKEAWAY', 'DELIVERY'],
    stations: [
      { code: 'CHAAT', name: 'Chaat / Live' },
      { code: 'PACK', name: 'Mithai Packing' },
    ],
    cookingNotes: ['Assorted Box', 'Gift Ribbon', 'Sugar Free', 'No Onion / Garlic', 'Jain'],
    settingsDefaults: {
      taxPricingMode: 'INCLUSIVE',
      autoPrintBill: true,
      autoPrintKot: false,
      inventoryMode: 'SIMPLE_STOCK',
      autoUnavailableOnZeroStock: false,
      kdsWarningMinutes: 8,
      kdsOverdueMinutes: 15,
      receiptShowHsn: true,
      dayCutoffHour: 4,
    },
    config: mergeConfig(BASE_OPERATIONAL_CONFIG, {
      service: {
        defaultPosMode: 'QUICK_ORDER',
        paymentTiming: 'PAY_FIRST',
        tableManagementMode: 'OFF',
        allowMergeTransferSplit: false,
      },
      token: { numberingMode: 'HYBRID', prefix: 'M', dailyReset: true, displayEnabled: false },
      kitchen: { kotMode: 'OFF_DIRECT_COUNTER' },
      catalog: {
        posDensity: 'COMPACT_GRID',
        showItemImagesInPos: false,
        shortcodeEntryEnabled: true,
        barcodeScanningEnabled: true,
        weightedItemsEnabled: true,
        assortedBoxEnabled: true,
      },
      taxExtras: { dualTaxSupplyEnabled: true },
      hospitality: { reservationsEnabled: false, waitlistEnabled: false, guestCaptureMode: 'OFF' },
      inventoryExtras: { batchExpiryAlertsEnabled: true, expiryWarnDays: 2 },
    }),
  },

  DESSERT_ICE_CREAM: {
    code: 'DESSERT_ICE_CREAM',
    label: 'Ice Cream & Desserts',
    group: 'Hybrid / Retail-F&B',
    description: 'Auto-prompted scoop/cone/topping modifiers, weighted tubs, rapid pay-first checkout, and freezer expiry tracking.',
    enabledChannels: ['COUNTER', 'TAKEAWAY', 'DELIVERY'],
    stations: [
      { code: 'SCOOP', name: 'Scoop Counter' },
      { code: 'WAFFLE', name: 'Waffles & Crepes' },
    ],
    cookingNotes: ['Cup', 'Waffle Cone', 'Extra Sprinkles', 'No Nuts', 'Dry Ice Pack'],
    settingsDefaults: {
      taxPricingMode: 'INCLUSIVE',
      autoPrintBill: true,
      autoPrintKot: true,
      inventoryMode: 'SIMPLE_STOCK',
      autoUnavailableOnZeroStock: true,
      kdsWarningMinutes: 5,
      kdsOverdueMinutes: 10,
      receiptShowHsn: false,
      dayCutoffHour: 4,
    },
    config: mergeConfig(BASE_OPERATIONAL_CONFIG, {
      service: {
        defaultPosMode: 'QUICK_ORDER',
        paymentTiming: 'PAY_FIRST',
        tableManagementMode: 'OFF',
        allowMergeTransferSplit: false,
      },
      token: { numberingMode: 'DAILY_TOKEN', prefix: 'D', dailyReset: true, displayEnabled: false },
      kitchen: { kotMode: 'KDS_ONLY' },
      catalog: {
        posDensity: 'STANDARD',
        showItemImagesInPos: true,
        weightedItemsEnabled: true,
        modifiersPromptMode: 'AUTO_CONVERSATIONAL',
      },
      hospitality: { reservationsEnabled: false, waitlistEnabled: false, guestCaptureMode: 'OFF' },
      inventoryExtras: { batchExpiryAlertsEnabled: true, expiryWarnDays: 5 },
    }),
  },

  BAR: {
    code: 'BAR',
    label: 'Bar, Pub & Lounge',
    group: 'Nightlife',
    description: 'Open bar tabs, happy hours, 5 AM late-night day cutoff, strict peg/ml & blind-close loss prevention, liquor VAT ready.',
    enabledChannels: ['DINE_IN', 'BAR_TAB'],
    stations: [
      { code: 'BAR', name: 'Bar Counter' },
      { code: 'MAIN', name: 'Main Kitchen' },
      { code: 'TANDOOR', name: 'Tandoor / Grill' },
    ],
    cookingNotes: ['On the Rocks', 'Neat', 'Less Ice', 'Extra Lime', 'No Garnish', 'Less Spicy'],
    settingsDefaults: {
      taxPricingMode: 'EXCLUSIVE',
      autoPrintBill: false,
      autoPrintKot: true,
      inventoryMode: 'TRACKED',
      autoUnavailableOnZeroStock: false,
      kdsWarningMinutes: 8,
      kdsOverdueMinutes: 18,
      receiptShowHsn: false,
      dayCutoffHour: 5,
    },
    config: mergeConfig(BASE_OPERATIONAL_CONFIG, {
      service: {
        defaultPosMode: 'TABLES',
        paymentTiming: 'PAY_LATER',
        tableManagementMode: 'FULL_FLOORPLAN',
        tableLifecycleMode: 'EXTENDED',
        coversPromptMode: 'OPTIONAL',
        openTabsEnabled: true,
        tabIdPrompt: 'TABLE_OR_NAME',
      },
      kitchen: { coursingMode: 'OPTIONAL', courses: DEFAULT_COURSES },
      catalog: { happyHourPricingEnabled: true, allowOpenPriceItems: true },
      taxExtras: { liquorVatEnabled: true, splitBillModes: ['EVEN', 'BY_ITEM', 'BY_SEAT', 'BY_AMOUNT'] },
      security: { requireManagerPinAfterKot: true, blindShiftClose: true, maxReprintsBeforePin: 2 },
      inventoryExtras: { liquorPegTrackingEnabled: true },
      labels: { tables: 'Tables & Bar Tabs' },
    }),
  },

  CLOUD_KITCHEN: {
    code: 'CLOUD_KITCHEN',
    label: 'Cloud / Dark Kitchen',
    group: 'Off-Premise & Events',
    description: 'Delivery hub workflow, virtual brands ready, decoupled online accept/print, tight KDS SLAs, and auto-86 on zero stock.',
    enabledChannels: ['DELIVERY', 'TAKEAWAY', 'AGGREGATOR_SWIGGY', 'AGGREGATOR_ZOMATO'],
    stations: [
      { code: 'MAIN', name: 'Hot Line' },
      { code: 'TANDOOR', name: 'Tandoor' },
      { code: 'PACK', name: 'Dispatch & Pack' },
    ],
    cookingNotes: ['Send Cutlery', 'No Cutlery', 'Extra Dip', 'Sealed Pack', 'Jain'],
    settingsDefaults: {
      taxPricingMode: 'EXCLUSIVE',
      autoPrintBill: false,
      autoPrintKot: true,
      inventoryMode: 'TRACKED',
      autoUnavailableOnZeroStock: true,
      kdsWarningMinutes: 8,
      kdsOverdueMinutes: 15,
      receiptShowHsn: false,
      dayCutoffHour: 4,
    },
    config: mergeConfig(BASE_OPERATIONAL_CONFIG, {
      service: {
        defaultPosMode: 'DELIVERY_HUB',
        paymentTiming: 'PAY_FIRST',
        tableManagementMode: 'OFF',
        allowMergeTransferSplit: false,
      },
      token: { numberingMode: 'DAILY_TOKEN', prefix: 'CK', dailyReset: true, perChannel: true, displayEnabled: false },
      kitchen: { kotMode: 'FULL', kotShowOrderType: true, kotShowPrepTime: true },
      catalog: { posDensity: 'COMPACT_GRID', virtualBrandsEnabled: true },
      hospitality: { reservationsEnabled: false, waitlistEnabled: false, guestCaptureMode: 'PROMPT_PHONE' },
      labels: { orders: 'Dispatch Queue', kots: 'Kitchen Line' },
    }),
  },

  FOOD_TRUCK_KIOSK: {
    code: 'FOOD_TRUCK_KIOSK',
    label: 'Food Truck / Kiosk',
    group: 'Counter & Fast',
    description: 'Zero-clutter fast punch screen with daily token numbers and minimal setup—hides floorplan, bookings, and inventory.',
    enabledChannels: ['COUNTER', 'TAKEAWAY'],
    stations: [{ code: 'MAIN', name: 'Truck Line' }],
    cookingNotes: ['Less Spicy', 'Extra Spicy', 'No Onion', 'Extra Sauce'],
    settingsDefaults: {
      taxPricingMode: 'INCLUSIVE',
      autoPrintBill: true,
      autoPrintKot: false,
      inventoryMode: 'DISABLED',
      autoUnavailableOnZeroStock: false,
      kdsWarningMinutes: 5,
      kdsOverdueMinutes: 10,
      receiptShowHsn: false,
      dayCutoffHour: 4,
    },
    config: mergeConfig(BASE_OPERATIONAL_CONFIG, {
      service: {
        defaultPosMode: 'QUICK_ORDER',
        paymentTiming: 'PAY_FIRST',
        tableManagementMode: 'OFF',
        allowMergeTransferSplit: false,
      },
      token: { numberingMode: 'DAILY_TOKEN', prefix: 'Q', dailyReset: true, displayEnabled: false },
      kitchen: { kotMode: 'KDS_ONLY' },
      catalog: { posDensity: 'COMPACT_GRID', showItemImagesInPos: false },
      receipts: { showTokenProminent: true, showCoversAndWaiter: false },
      hospitality: { reservationsEnabled: false, waitlistEnabled: false, guestCaptureMode: 'OFF' },
      labels: { orders: 'Tokens' },
    }),
  },

  FOOD_COURT: {
    code: 'FOOD_COURT',
    label: 'Food Court Stall',
    group: 'Counter & Fast',
    description: 'High-volume counter billing with prominent token queue & TV display readiness, pay-first, zero table clutter.',
    enabledChannels: ['COUNTER', 'TAKEAWAY'],
    stations: [{ code: 'COUNTER_1', name: 'Main Counter' }],
    cookingNotes: ['No Onion', 'Jain', 'Less Spicy', 'Pack'],
    settingsDefaults: {
      taxPricingMode: 'INCLUSIVE',
      autoPrintBill: true,
      autoPrintKot: true,
      inventoryMode: 'SIMPLE_STOCK',
      autoUnavailableOnZeroStock: true,
      kdsWarningMinutes: 5,
      kdsOverdueMinutes: 10,
      receiptShowHsn: false,
      dayCutoffHour: 4,
    },
    config: mergeConfig(BASE_OPERATIONAL_CONFIG, {
      service: {
        defaultPosMode: 'TOKEN_QUEUE',
        paymentTiming: 'PAY_FIRST',
        tableManagementMode: 'OFF',
        allowMergeTransferSplit: false,
      },
      token: { numberingMode: 'DAILY_TOKEN', prefix: 'F', dailyReset: true, displayEnabled: true },
      kitchen: { kotMode: 'KDS_ONLY', kdsBumpMarksTokenReady: true },
      catalog: { posDensity: 'COMPACT_GRID', showItemImagesInPos: false, shortcodeEntryEnabled: true },
      receipts: { showTokenProminent: true, showCoversAndWaiter: false },
      hospitality: { reservationsEnabled: false, waitlistEnabled: false, guestCaptureMode: 'OFF' },
      labels: { orders: 'Token Board', kots: 'Kitchen Display' },
    }),
  },

  CATERING_BANQUET: {
    code: 'CATERING_BANQUET',
    label: 'Catering & Banquet',
    group: 'Off-Premise & Events',
    description: 'Scheduled event orders with advance deposits, B2B GSTIN & HSN invoices, and house credit ledger.',
    enabledChannels: ['CATERING', 'DELIVERY'],
    stations: [
      { code: 'BANQUET', name: 'Banquet Prep' },
      { code: 'PACK', name: 'Dispatch' },
    ],
    cookingNotes: ['Jain Counter', 'Veg Only', 'No Nuts', 'Live Chafing Setup'],
    settingsDefaults: {
      taxPricingMode: 'EXCLUSIVE',
      autoPrintBill: false,
      autoPrintKot: true,
      inventoryMode: 'TRACKED',
      autoUnavailableOnZeroStock: false,
      kdsWarningMinutes: 30,
      kdsOverdueMinutes: 60,
      receiptShowHsn: true,
      dayCutoffHour: 4,
    },
    config: mergeConfig(BASE_OPERATIONAL_CONFIG, {
      service: {
        defaultPosMode: 'ACTIVE_CHECKS',
        paymentTiming: 'PAY_LATER',
        tableManagementMode: 'OFF',
      },
      catalog: { advanceOrdersEnabled: true, advanceDepositPct: 40, allowOpenPriceItems: true },
      taxExtras: { b2bGstinPrompt: true },
      hospitality: { reservationsEnabled: false, waitlistEnabled: false, guestCaptureMode: 'REQUIRED_PHONE' },
    }),
  },
};

export function getArchetypePreset(code: string | null | undefined): ArchetypePreset {
  if (code && code in OUTLET_ARCHETYPES) {
    return OUTLET_ARCHETYPES[code as OutletTypeCode];
  }
  return OUTLET_ARCHETYPES.DINE_IN;
}

/**
 * Safely merges stored JSONB `operational_config` over the archetype's preset defaults.
 * Never throws on missing/partial legacy blobs.
 */
export function resolveOperationalConfig(
  outletType: string | null | undefined,
  raw: unknown,
): OperationalConfig {
  const preset = getArchetypePreset(outletType);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return structuredClone(preset.config);
  }
  const merged = mergeConfig(preset.config, raw as DeepPartial<OperationalConfig>);
  const parsed = operationalConfigSchema.safeParse(merged);
  return parsed.success ? parsed.data : structuredClone(preset.config);
}

export interface ConfigDiffItem {
  path: string;
  section: string;
  label: string;
  from: string;
  to: string;
}

const DIFF_LABELS: Record<string, { section: string; label: string }> = {
  'service.defaultPosMode': { section: 'Service Flow', label: 'POS Landing Mode' },
  'service.paymentTiming': { section: 'Service Flow', label: 'Payment Timing' },
  'service.tableManagementMode': { section: 'Service Flow', label: 'Table Management' },
  'service.tableLifecycleMode': { section: 'Service Flow', label: 'Table Status Flow' },
  'service.seatTrackingEnabled': { section: 'Service Flow', label: 'Seat Tracking' },
  'service.coversPromptMode': { section: 'Service Flow', label: 'Guest Count (Covers)' },
  'service.openTabsEnabled': { section: 'Service Flow', label: 'Open Bar Tabs' },
  'token.numberingMode': { section: 'Tokens', label: 'Order Numbering' },
  'token.displayEnabled': { section: 'Tokens', label: 'Token Display Board' },
  'kitchen.kotMode': { section: 'Kitchen', label: 'KOT Mode' },
  'kitchen.coursingMode': { section: 'Kitchen', label: 'Dine-In Coursing' },
  'catalog.posDensity': { section: 'Catalog', label: 'POS Card Density' },
  'catalog.showItemImagesInPos': { section: 'Catalog', label: 'Item Images in POS' },
  'catalog.barcodeScanningEnabled': { section: 'Catalog', label: 'Barcode Scanning' },
  'catalog.weightedItemsEnabled': { section: 'Catalog', label: 'Weighted (Decimal) Items' },
  'catalog.modifiersPromptMode': { section: 'Catalog', label: 'Modifier Prompt Style' },
  'catalog.advanceOrdersEnabled': { section: 'Catalog', label: 'Advance / Custom Orders' },
  'catalog.happyHourPricingEnabled': { section: 'Catalog', label: 'Happy Hour Pricing' },
  'catalog.virtualBrandsEnabled': { section: 'Catalog', label: 'Virtual Brands' },
  'taxExtras.dualTaxSupplyEnabled': { section: 'Tax', label: 'Dual Tax (Goods vs Service)' },
  'taxExtras.liquorVatEnabled': { section: 'Tax', label: 'Liquor VAT Split' },
  'receipts.showTokenProminent': { section: 'Receipts', label: 'Prominent Token on Bill' },
  'hospitality.reservationsEnabled': { section: 'Hospitality', label: 'Table Bookings' },
  'hospitality.waitlistEnabled': { section: 'Hospitality', label: 'Wait Queue' },
  'security.blindShiftClose': { section: 'Security', label: 'Blind Shift Close' },
  'security.requireManagerPinAfterKot': { section: 'Security', label: 'Manager PIN After KOT' },
  'inventoryExtras.batchExpiryAlertsEnabled': { section: 'Inventory', label: 'Batch Expiry Alerts' },
};

function fmtVal(v: unknown): string {
  if (typeof v === 'boolean') return v ? 'On' : 'Off';
  if (v === null || v === undefined) return '—';
  return String(v);
}

/**
 * Produces a transparent human-readable diff before re-applying an archetype preset.
 * Never touches menus, invoices, or historical transactions.
 */
export function diffArchetypePreset(
  current: OperationalConfig,
  target: OperationalConfig,
): ConfigDiffItem[] {
  const diffs: ConfigDiffItem[] = [];
  for (const [path, meta] of Object.entries(DIFF_LABELS)) {
    const [group, key] = path.split('.') as [keyof OperationalConfig, string];
    const fromVal = (current[group] as Record<string, unknown>)[key];
    const toVal = (target[group] as Record<string, unknown>)[key];
    if (JSON.stringify(fromVal) !== JSON.stringify(toVal)) {
      diffs.push({
        path,
        section: meta.section,
        label: meta.label,
        from: fmtVal(fromVal),
        to: fmtVal(toVal),
      });
    }
  }
  return diffs;
}

export interface ModuleVisibility {
  floorplan: boolean;
  reservations: boolean;
  waitlist: boolean;
  inventory: boolean;
  procurement: boolean;
  kots: boolean;
  crm: boolean;
}

export function getModuleVisibility(
  config: OperationalConfig,
  inventoryMode: string,
): ModuleVisibility {
  return {
    floorplan: config.service.tableManagementMode !== 'OFF',
    reservations: config.hospitality.reservationsEnabled && config.service.tableManagementMode !== 'OFF',
    waitlist: config.hospitality.waitlistEnabled && config.service.tableManagementMode !== 'OFF',
    inventory: inventoryMode !== 'DISABLED',
    procurement: inventoryMode === 'TRACKED',
    kots: config.kitchen.kotMode !== 'OFF_DIRECT_COUNTER',
    crm: config.hospitality.guestCaptureMode !== 'OFF',
  };
}
