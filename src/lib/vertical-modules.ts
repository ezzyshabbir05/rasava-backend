/**
 * Pure domain helpers for Phase 3 vertical modules:
 * - Bar/Cafe Happy Hour window matching (including overnight windows)
 * - Indian GST vs. State Liquor VAT vs. Retail Goods HSN split-tax bucketing
 * - Bakery/Catering advance order balance computation
 * - Bar peg-to-ml stock depletion helper
 */

export interface HappyHourWindowRule {
  isActive: boolean;
  daysOfWeek: number[]; // ISO weekdays: 1 = Mon .. 7 = Sun
  startTime: string; // HH:MM (24h IST)
  endTime: string; // HH:MM (24h IST)
  discountBps: number;
  categoryIds: string[];
  channelCodes: string[];
}

function hhmmToMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(':');
  return (Number(hStr) || 0) * 60 + (Number(mStr) || 0);
}

/**
 * Evaluates whether a Happy Hour rule is active at the given IST timestamp
 * for the specified category & order channel. Supports overnight ranges (e.g. 22:00–02:00).
 */
export function isHappyHourActive(
  rule: HappyHourWindowRule,
  opts: {
    nowUtc: Date;
    categoryId?: string | null;
    channelCode?: string | null;
  },
): boolean {
  if (!rule.isActive || rule.discountBps <= 0) return false;

  if (rule.channelCodes.length > 0) {
    if (!opts.channelCode) return false;
    const chUp = opts.channelCode.toUpperCase();
    if (!rule.channelCodes.some((c) => c.toUpperCase() === chUp)) return false;
  }
  if (rule.categoryIds.length > 0) {
    if (!opts.categoryId) return false;
    if (!rule.categoryIds.includes(opts.categoryId)) return false;
  }

  const istMs = opts.nowUtc.getTime() + 5.5 * 60 * 60 * 1000;
  const ist = new Date(istMs);
  // Convert JS UTC day (0=Sun..6=Sat) to ISO weekday (1=Mon..7=Sun)
  const jsDay = ist.getUTCDay();
  const isoDay = jsDay === 0 ? 7 : jsDay;
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();

  const start = hhmmToMinutes(rule.startTime);
  const end = hhmmToMinutes(rule.endTime);

  const allowedDays = rule.daysOfWeek.length > 0 ? rule.daysOfWeek : [1, 2, 3, 4, 5, 6, 7];

  if (start <= end) {
    return allowedDays.includes(isoDay) && mins >= start && mins < end;
  }
  // Overnight window (e.g. 22:00 -> 02:00): after start uses today; before end uses yesterday
  if (mins >= start) {
    return allowedDays.includes(isoDay);
  }
  if (mins < end) {
    const prevIsoDay = isoDay === 1 ? 7 : isoDay - 1;
    return allowedDays.includes(prevIsoDay);
  }
  return false;
}

export interface TaxableLineInput {
  taxableMinor: number;
  taxRegime?: 'GST' | 'STATE_VAT' | string;
  gstRateBps?: number;
  vatRateBps?: number;
  channelTaxSupplyType?: 'RESTAURANT_SERVICE' | 'GOODS_RETAIL' | string;
}

export interface SplitTaxBucketSummary {
  gstRestaurantServiceTaxableMinor: number;
  gstRestaurantServiceTaxMinor: number;
  gstGoodsRetailTaxableMinor: number;
  gstGoodsRetailTaxMinor: number;
  stateVatTaxableMinor: number;
  stateVatTaxMinor: number;
  totalTaxMinor: number;
}

/**
 * Separates a mixed Indian restaurant bill into legally distinct tax buckets:
 * 1) Food/non-alcoholic Restaurant Service GST (5% default, or 18% if specified_premises_18pct)
 * 2) Packaged Retail Counter Goods GST (item HSN rate, ITC-eligible)
 * 3) Alcoholic Beverages State Excise / VAT (outside GST scope)
 */
export function computeSplitTaxBuckets(
  lines: TaxableLineInput[],
  specifiedPremises18pct = false,
): SplitTaxBucketSummary {
  const out: SplitTaxBucketSummary = {
    gstRestaurantServiceTaxableMinor: 0,
    gstRestaurantServiceTaxMinor: 0,
    gstGoodsRetailTaxableMinor: 0,
    gstGoodsRetailTaxMinor: 0,
    stateVatTaxableMinor: 0,
    stateVatTaxMinor: 0,
    totalTaxMinor: 0,
  };

  for (const ln of lines) {
    const amt = Math.max(0, Math.round(ln.taxableMinor));
    if (amt === 0) continue;

    if ((ln.taxRegime ?? 'GST').toUpperCase() === 'STATE_VAT') {
      const rate = Math.max(0, Math.min(10000, ln.vatRateBps ?? 0));
      const tax = Math.round((amt * rate) / 10000);
      out.stateVatTaxableMinor += amt;
      out.stateVatTaxMinor += tax;
      out.totalTaxMinor += tax;
      continue;
    }

    if ((ln.channelTaxSupplyType ?? 'RESTAURANT_SERVICE').toUpperCase() === 'GOODS_RETAIL') {
      const rate = Math.max(0, Math.min(10000, ln.gstRateBps ?? 500));
      const tax = Math.round((amt * rate) / 10000);
      out.gstGoodsRetailTaxableMinor += amt;
      out.gstGoodsRetailTaxMinor += tax;
      out.totalTaxMinor += tax;
      continue;
    }

    const effRate = specifiedPremises18pct ? 1800 : Math.max(0, Math.min(10000, ln.gstRateBps ?? 500));
    const tax = Math.round((amt * effRate) / 10000);
    out.gstRestaurantServiceTaxableMinor += amt;
    out.gstRestaurantServiceTaxMinor += tax;
    out.totalTaxMinor += tax;
  }

  return out;
}

/**
 * Computes remaining balance due on a Bakery custom cake / Catering advance order.
 */
export function computeAdvanceBalanceMinor(grandTotalMinor: number, depositMinor: number): {
  depositMinor: number;
  balanceDueMinor: number;
  isFullyPrepaid: boolean;
} {
  const total = Math.max(0, Math.round(grandTotalMinor));
  const deposit = Math.max(0, Math.min(total, Math.round(depositMinor)));
  const balanceDueMinor = total - deposit;
  return { depositMinor: deposit, balanceDueMinor, isFullyPrepaid: balanceDueMinor === 0 };
}

/**
 * Computes suggested milliliter deduction for peg-based bar recipes (e.g. 2 × 60ml = 120ml).
 */
export function computeLiquorMlDeduction(pegMl: number, quantityThousandths: number): number {
  if (pegMl <= 0 || quantityThousandths <= 0) return 0;
  return Math.round((pegMl * quantityThousandths) / 1000);
}
