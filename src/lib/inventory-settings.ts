import { z } from 'zod';

/**
 * Ownership structure for an outlet — intentionally SEPARATE from `outlets.outlet_type`
 * (service format like DINE_IN, FINE_DINING, QSR).
 */
export const OWNERSHIP_TYPES = [
  'INDEPENDENT',
  'COCO',
  'FOFO',
  'FICO',
  'COFO',
  'CENTRAL_KITCHEN',
] as const;

export type OwnershipType = (typeof OWNERSHIP_TYPES)[number];

export interface OwnershipMeta {
  code: OwnershipType;
  label: string;
  shortLabel: string;
  description: string;
  recommendedConfig: Partial<InventoryConfig>;
}

export const DEFAULT_DOC_NUMBER_TEMPLATES = {
  PO: 'PO/{FY}/{SEQ:4}',
  GRN: 'GRN/{FY}/{SEQ:4}',
  PRET: 'PR/{FY}/{SEQ:4}',
  IND: 'IND/{FY}/{SEQ:4}',
  TRF: 'TRF/{FY}/{SEQ:4}',
  RMS: 'RMS/{FY}/{SEQ:4}',
  RMSR: 'RMR/{FY}/{SEQ:4}',
  CONV: 'CNV/{FY}/{SEQ:4}',
  SC: 'AUD/{FY}/{SEQ:4}',
  PB: 'PRD/{FY}/{SEQ:4}',
} as const;

export type InventoryDocType = keyof typeof DEFAULT_DOC_NUMBER_TEMPLATES;

export const docNumberTemplatesSchema = z.object({
  PO: z.string().trim().min(3).max(32).default(DEFAULT_DOC_NUMBER_TEMPLATES.PO),
  GRN: z.string().trim().min(3).max(32).default(DEFAULT_DOC_NUMBER_TEMPLATES.GRN),
  PRET: z.string().trim().min(3).max(32).default(DEFAULT_DOC_NUMBER_TEMPLATES.PRET),
  IND: z.string().trim().min(3).max(32).default(DEFAULT_DOC_NUMBER_TEMPLATES.IND),
  TRF: z.string().trim().min(3).max(32).default(DEFAULT_DOC_NUMBER_TEMPLATES.TRF),
  RMS: z.string().trim().min(3).max(32).default(DEFAULT_DOC_NUMBER_TEMPLATES.RMS),
  RMSR: z.string().trim().min(3).max(32).default(DEFAULT_DOC_NUMBER_TEMPLATES.RMSR),
  CONV: z.string().trim().min(3).max(32).default(DEFAULT_DOC_NUMBER_TEMPLATES.CONV),
  SC: z.string().trim().min(3).max(32).default(DEFAULT_DOC_NUMBER_TEMPLATES.SC),
  PB: z.string().trim().min(3).max(32).default(DEFAULT_DOC_NUMBER_TEMPLATES.PB),
});

/**
 * 36-control Inventory Settings configuration.
 * The 7 POS-hot columns (`inventoryMode`, `inventoryDeductionMode`, `autoUnavailableOnZeroStock`,
 * `inventoryAllowNegativeStock`, `inventoryBlindCount`, `inventoryDefaultStorageAreas`,
 * `priceAlertThresholdBps`) are stored as top-level columns on `outlet_settings`; the remaining
 * 29 controls are stored in `outlet_settings.inventory_config` jsonb.
 */
export const inventoryConfigSchema = z.object({
  // 1. Tracking & Deduction (additional to top-level mode/deduction/autoUnavailable)
  autoDeductSubRecipes: z.boolean().default(true),
  autoDeductAddonRecipes: z.boolean().default(true),
  deductOnKotOrBill: z.enum(['ON_BILL', 'ON_SETTLE', 'ON_KOT']).default('ON_SETTLE'),

  // 2. Stock Safety & Costing (additional to top-level allowNegativeStock)
  blockNegativeBackofficeMoves: z.boolean().default(true),
  costingMethod: z.enum(['WEIGHTED_AVG', 'FIFO', 'LAST_PURCHASE']).default('WEIGHTED_AVG'),
  includeGstInCost: z.boolean().default(true),
  includeFreightInLandedCost: z.boolean().default(true),
  roundOffPrecisionDecimals: z.union([z.literal(2), z.literal(3)]).default(2),

  // 3. Purchasing, PO & GRN (additional to top-level priceAlertThresholdBps)
  requirePoApproval: z.boolean().default(false),
  poApprovalThresholdMinor: z.number().int().min(0).max(100_000_000_00).default(0),
  allowDirectPurchaseWithoutPo: z.boolean().default(true),
  allowOverReceiptPct: z.number().min(0).max(50).default(10),
  requireSupplierInvoiceRef: z.boolean().default(false),
  defaultCreditDays: z.number().int().min(0).max(365).default(7),

  // 4. Indents, Transfers & Raw Sales
  enableIndents: z.boolean().default(true),
  requireIndentApproval: z.boolean().default(false),
  defaultCentralKitchenOutletId: z.string().uuid().nullable().default(null),
  transferPricingMode: z.enum(['COST', 'COST_PLUS_PCT', 'SELLING_PRICE']).default('COST'),
  transferMarkupPct: z.number().min(0).max(100).default(0),
  allowRawMaterialSales: z.boolean().default(false),

  // 5. Wastage, Conversion & Audits (additional to top-level blindCount)
  requireWastageReason: z.boolean().default(true),
  requireWastageApprovalAboveMinor: z.number().int().min(0).max(100_000_000_00).default(0),
  enableStaffMealTracking: z.boolean().default(true),
  requireClosingStockDaily: z.boolean().default(false),
  freezeTransactionsBeforeDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),

  // 6. Expiry & Document Series (additional to top-level defaultStorageAreas)
  trackExpiryDefault: z.boolean().default(false),
  expiryWarningDays: z.number().int().min(1).max(90).default(7),
  blockExpiredBatchUsage: z.boolean().default(false),
  docNumberTemplates: docNumberTemplatesSchema.default({ ...DEFAULT_DOC_NUMBER_TEMPLATES }),
});

export type InventoryConfig = z.infer<typeof inventoryConfigSchema>;

export const BASE_INVENTORY_CONFIG: InventoryConfig = inventoryConfigSchema.parse({});

export function resolveInventoryConfig(raw: unknown): InventoryConfig {
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const templates =
    input.docNumberTemplates && typeof input.docNumberTemplates === 'object'
      ? { ...DEFAULT_DOC_NUMBER_TEMPLATES, ...(input.docNumberTemplates as Record<string, unknown>) }
      : { ...DEFAULT_DOC_NUMBER_TEMPLATES };
  const parsed = inventoryConfigSchema.safeParse({
    ...BASE_INVENTORY_CONFIG,
    ...input,
    docNumberTemplates: templates,
  });
  return parsed.success ? parsed.data : { ...BASE_INVENTORY_CONFIG };
}

export const OWNERSHIP_PRESETS: Record<OwnershipType, OwnershipMeta> = {
  INDEPENDENT: {
    code: 'INDEPENDENT',
    label: 'Independent Outlet',
    shortLabel: 'Independent',
    description: 'Single-site owner-operated restaurant buying directly from local suppliers.',
    recommendedConfig: {
      enableIndents: false,
      requirePoApproval: false,
      allowDirectPurchaseWithoutPo: true,
      allowRawMaterialSales: false,
    },
  },
  COCO: {
    code: 'COCO',
    label: 'Company Owned, Company Operated (COCO)',
    shortLabel: 'COCO',
    description: 'Corporate-run branch with centralized purchasing, indents, and strict audit controls.',
    recommendedConfig: {
      enableIndents: true,
      requireIndentApproval: true,
      requirePoApproval: true,
      allowDirectPurchaseWithoutPo: false,
      transferPricingMode: 'COST',
      requireClosingStockDaily: true,
      allowRawMaterialSales: false,
    },
  },
  FOFO: {
    code: 'FOFO',
    label: 'Franchise Owned, Franchise Operated (FOFO)',
    shortLabel: 'FOFO',
    description: 'Franchisee-run outlet placing indents/purchases from the brand or approved vendors.',
    recommendedConfig: {
      enableIndents: true,
      requireIndentApproval: false,
      allowDirectPurchaseWithoutPo: true,
      transferPricingMode: 'COST_PLUS_PCT',
      transferMarkupPct: 5,
      allowRawMaterialSales: false,
    },
  },
  FICO: {
    code: 'FICO',
    label: 'Franchise Invested, Company Operated (FICO)',
    shortLabel: 'FICO',
    description: 'Franchisee-owned asset managed by corporate operations with standard brand supply chain.',
    recommendedConfig: {
      enableIndents: true,
      requireIndentApproval: true,
      requirePoApproval: true,
      allowDirectPurchaseWithoutPo: false,
      transferPricingMode: 'COST',
      requireClosingStockDaily: true,
      allowRawMaterialSales: false,
    },
  },
  COFO: {
    code: 'COFO',
    label: 'Company Owned, Franchise Operated (COFO)',
    shortLabel: 'COFO',
    description: 'Company-owned store run by a franchise partner with controlled vendor & closing rules.',
    recommendedConfig: {
      enableIndents: true,
      requireIndentApproval: true,
      allowDirectPurchaseWithoutPo: false,
      transferPricingMode: 'COST_PLUS_PCT',
      transferMarkupPct: 5,
      requireClosingStockDaily: true,
    },
  },
  CENTRAL_KITCHEN: {
    code: 'CENTRAL_KITCHEN',
    label: 'Central Kitchen / Commissary',
    shortLabel: 'Central Kitchen',
    description: 'Hub that buys bulk raw stock, produces semi-finished prep, dispatches transfers & B2B sales.',
    recommendedConfig: {
      enableIndents: true,
      requireIndentApproval: false,
      requirePoApproval: true,
      allowDirectPurchaseWithoutPo: false,
      transferPricingMode: 'COST',
      allowRawMaterialSales: true,
      blockNegativeBackofficeMoves: true,
    },
  },
};

export const WASTAGE_TYPES = [
  'SPOILAGE',
  'EXPIRED',
  'DAMAGED',
  'STAFF_MEAL',
  'REMAKE',
  'THEFT',
  'OTHER',
] as const;

export type WastageType = (typeof WASTAGE_TYPES)[number];

export const THIRD_PARTY_TYPES = [
  'SUPPLIER',
  'BUYER',
  'CENTRAL_KITCHEN',
  'FRANCHISE',
  'OTHER',
] as const;

export type ThirdPartyType = (typeof THIRD_PARTY_TYPES)[number];

export const ITEM_CLASSES = ['RAW', 'SEMI_FINISHED', 'PACKAGED', 'CONSUMABLE'] as const;
export type ItemClass = (typeof ITEM_CLASSES)[number];

export const COMMON_UNITS = [
  'g', 'kg', 'ml', 'L', 'pcs', 'nos', 'pack', 'box', 'bag', 'tin', 'bottle', 'crate', 'dozen', 'peg', 'portion',
] as const;

export const DEFAULT_STORAGE_AREAS = [
  'Dry Store',
  'Walk-in Cooler',
  'Freezer',
  'Kitchen Line',
  'Bar',
  'Packaging',
] as const;

export interface FullInventorySettingsView {
  outletId: string;
  ownershipType: OwnershipType;
  inventoryMode: 'DISABLED' | 'SIMPLE_STOCK' | 'TRACKED';
  inventoryDeductionMode: 'ON_SALE_ASYNC' | 'EOD_THEORETICAL' | 'MANUAL_AUDIT_ONLY';
  autoUnavailableOnZeroStock: boolean;
  inventoryAllowNegativeStock: boolean;
  inventoryBlindCount: boolean;
  inventoryDefaultStorageAreas: string[];
  priceAlertThresholdBps: number;
  config: InventoryConfig;
}

/**
 * Converts a quantity string/number in a unit to base-unit thousandths (`_th`).
 * Uses exact integer-scaled arithmetic to prevent floating-point drift.
 */
export function toThousandths(qty: number): number {
  if (!Number.isFinite(qty)) return 0;
  return Math.round(qty * 1000);
}

/**
 * Given input quantity in thousandths and factor_to_base_th (thousandths of base unit per 1 input unit),
 * returns base unit quantity in thousandths.
 * Example: 2 kg (`inputQtyTh = 2000`) * 1 kg->g (`factorToBaseTh = 1000000`) / 1000 = `2000000` (2000 g in `_th`).
 */
export function computeBaseQtyTh(inputQtyTh: number, factorToBaseTh: number): number {
  if (inputQtyTh <= 0 || factorToBaseTh <= 0) return 0;
  return Math.round((inputQtyTh * factorToBaseTh) / 1000);
}

/**
 * Converts a unit cost in minor units (paise per 1 input unit) to micro-paise per 1 base unit (`_mp`).
 * 1 paise = 1000 micro-paise (`_mp`) — keeps per-gram precision exact!
 * Example: ₹100/kg (`unitCostMinor = 10000`) with `factorToBaseTh = 1000000` (1000 g/kg):
 * base unit cost = `10000 * 1000 * 1000 / 1000000` = `10000` micro-paise/g = 10 paise/g = ₹0.10/g.
 */
export function computeBaseUnitCostMp(unitCostMinor: number, factorToBaseTh: number): number {
  if (unitCostMinor <= 0 || factorToBaseTh <= 0) return 0;
  return Math.round((unitCostMinor * 1_000_000) / factorToBaseTh);
}

/**
 * Computes line total cost in paise from base qty (`_th`) and base unit cost (`_mp`).
 * baseQty = baseQtyTh / 1000, unitCostPaise = unitCostMp / 1000 => costPaise = (baseQtyTh * unitCostMp) / 1_000_000.
 */
export function computeCostMinorFromBase(baseQtyTh: number, unitCostMp: number): number {
  if (baseQtyTh <= 0 || unitCostMp <= 0) return 0;
  return Math.round((baseQtyTh * unitCostMp) / 1_000_000);
}

/**
 * Weighted average cost update in micro-paise per base unit.
 * If previous stock <= 0, the incoming cost becomes the new weighted average.
 */
export function computeWeightedAvgCostMp(
  prevStockTh: number,
  prevAvgCostMp: number,
  addedQtyTh: number,
  addedUnitCostMp: number,
): number {
  if (addedQtyTh <= 0) return Math.max(0, prevAvgCostMp);
  if (prevStockTh <= 0) return Math.max(0, addedUnitCostMp);
  const totalQty = prevStockTh + addedQtyTh;
  if (totalQty <= 0) return Math.max(0, addedUnitCostMp);
  const prevVal = prevStockTh * Math.max(0, prevAvgCostMp);
  const addVal = addedQtyTh * Math.max(0, addedUnitCostMp);
  return Math.round((prevVal + addVal) / totalQty);
}

/**
 * Distributes freight/extra landed cost across lines proportional to taxable value.
 * Remainder paise is placed on the largest line so the sum equals `totalFreightMinor` exactly.
 */
export function allocateLandedCostMinor(
  lineSubtotalsMinor: number[],
  totalFreightMinor: number,
): number[] {
  const n = lineSubtotalsMinor.length;
  if (n === 0 || totalFreightMinor <= 0) return lineSubtotalsMinor.map(() => 0);
  const sum = lineSubtotalsMinor.reduce((acc, v) => acc + Math.max(0, v), 0);
  if (sum <= 0) {
    const even = Math.floor(totalFreightMinor / n);
    const out = lineSubtotalsMinor.map(() => even);
    out[0] = (out[0] ?? 0) + (totalFreightMinor - even * n);
    return out;
  }
  const out = lineSubtotalsMinor.map((v) => Math.floor((Math.max(0, v) * totalFreightMinor) / sum));
  const used = out.reduce((a, b) => a + b, 0);
  const rem = totalFreightMinor - used;
  if (rem !== 0) {
    let maxIdx = 0;
    for (let i = 1; i < n; i++) {
      if ((lineSubtotalsMinor[i] ?? 0) > (lineSubtotalsMinor[maxIdx] ?? 0)) maxIdx = i;
    }
    out[maxIdx] = (out[maxIdx] ?? 0) + rem;
  }
  return out;
}

/**
 * Computes GST split (CGST + SGST for intra-state, IGST for inter-state).
 * Uses `outletStateCode` vs `placeOfSupplyState`. Missing state defaults to intra-state.
 */
export function computeGstSplit(
  taxableMinor: number,
  taxRateBps: number,
  outletStateCode: string | null | undefined,
  placeOfSupplyState: string | null | undefined,
): { taxMinor: number; cgstMinor: number; sgstMinor: number; igstMinor: number; isInterState: boolean } {
  const cleanTaxable = Math.max(0, Math.round(taxableMinor));
  const cleanRate = Math.max(0, Math.round(taxRateBps));
  const taxMinor = Math.round((cleanTaxable * cleanRate) / 10_000);
  const outState = (outletStateCode ?? '').trim().toUpperCase();
  const posState = (placeOfSupplyState ?? '').trim().toUpperCase();
  const isInterState = Boolean(outState && posState && outState !== posState);
  if (isInterState) {
    return { taxMinor, cgstMinor: 0, sgstMinor: 0, igstMinor: taxMinor, isInterState: true };
  }
  const cgstMinor = Math.floor(taxMinor / 2);
  const sgstMinor = taxMinor - cgstMinor;
  return { taxMinor, cgstMinor, sgstMinor, igstMinor: 0, isInterState: false };
}

const IST_OFFSET_MS = 330 * 60 * 1000;

function formatIstYmd(d: Date): string {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * Computes Indian Financial Year label (April-March), e.g., `2627`.
 */
export function currentIndianFiscalYear(now = new Date()): string {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth(); // 0-indexed: April = 3
  const startYear = m >= 3 ? y : y - 1;
  return `${String(startYear).slice(-2)}${String(startYear + 1).slice(-2)}`;
}

/**
 * Formats an inventory document template like `PO/{FY}/{SEQ:4}`.
 */
export function renderInventoryDocNumber(template: string, fy: string, seq: number): string {
  const safeTpl = template.trim() || 'DOC/{FY}/{SEQ:4}';
  return safeTpl
    .replaceAll('{FY}', fy)
    .replace(/\{SEQ:(\d+)\}/g, (_, width) => String(seq).padStart(Number(width) || 4, '0'))
    .replaceAll('{SEQ}', String(seq));
}

/**
 * Checks whether a transaction date string (`YYYY-MM-DD`) falls before the period-lock cutoff.
 */
export function isDatePeriodLocked(
  freezeTransactionsBeforeDate: string | null | undefined,
  txDate: Date | string,
): boolean {
  if (!freezeTransactionsBeforeDate) return false;
  const iso =
    txDate instanceof Date
      ? formatIstYmd(txDate)
      : String(txDate).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  return iso < freezeTransactionsBeforeDate;
}

/**
 * Formats micro-paise per base unit as readable rupee string (e.g. ₹0.12/g or ₹120/kg).
 */
export function formatCostPerUnit(avgUnitCostMp: number | bigint | null | undefined, unit: string): string {
  const mp = Number(avgUnitCostMp ?? 0);
  if (mp <= 0) return `₹0/${unit}`;
  const rupees = mp / 100_000;
  if (rupees >= 1) return `₹${rupees.toFixed(2).replace(/\.00$/, '')}/${unit}`;
  return `₹${rupees.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}/${unit}`;
}

export function formatUnitConversion(unitCode: string, factorToBaseTh: number, baseUnitCode: string): string {
  const val = factorToBaseTh / 1000;
  const clean = Number.isInteger(val) ? String(val) : val.toFixed(3).replace(/\.?0+$/, '');
  return `1 ${unitCode} = ${clean} ${baseUnitCode}`;
}

/**
 * Computes unexplained variance for a stock audit row:
 * expectedClosing = opening + inbound - theoreticalUsage - loggedWastage - otherOutbound
 * Since `systemQtyTh` already reflects ledger balance (opening + inbound - recorded depletion - wastage - outbound),
 * unexplained variance = countedQtyTh - systemQtyTh.
 * When EOD theoretical mode is used (sale usage not yet posted to ledger), pass `unpostedTheoreticalUsageTh`.
 */
export function computeAuditRowVariance(params: {
  systemQtyTh: number;
  countedQtyTh: number;
  theoreticalUsageTh: number;
  loggedWastageTh: number;
  unpostedTheoreticalUsageTh?: number;
  avgUnitCostMp: number;
}): {
  varianceQtyTh: number;
  varianceCostMinor: number;
  unexplainedVarianceTh: number;
  unexplainedVarianceMinor: number;
} {
  const expectedAfterUnposted =
    params.systemQtyTh - Math.max(0, Math.round(params.unpostedTheoreticalUsageTh ?? 0));
  const varianceQtyTh = Math.round(params.countedQtyTh - params.systemQtyTh);
  const unexplainedVarianceTh = Math.round(params.countedQtyTh - expectedAfterUnposted);
  const signVar = varianceQtyTh < 0 ? -1 : 1;
  const signUnexp = unexplainedVarianceTh < 0 ? -1 : 1;
  return {
    varianceQtyTh,
    varianceCostMinor: signVar * computeCostMinorFromBase(Math.abs(varianceQtyTh), params.avgUnitCostMp),
    unexplainedVarianceTh,
    unexplainedVarianceMinor:
      signUnexp * computeCostMinorFromBase(Math.abs(unexplainedVarianceTh), params.avgUnitCostMp),
  };
}
