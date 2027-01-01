import { csvEscape } from './validators.ts';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export type OverviewRangeKey = '7d' | '4w' | '12m';
export type ReportsRangeKey = '3m' | '6m' | '12m';

export interface DailyRevenueRow {
  day: string; // YYYY-MM-DD in IST
  grossSalesMinor: number; // positive billed sales excluding credit notes
  taxMinor: number; // net GST (credit notes subtracted)
  discountMinor: number; // net discounts
  refundMinor: number; // positive magnitude of credit notes
  netRevenueMinor: number; // net grand total (credit notes subtracted)
  taxableMinor: number; // net taxable (grand total - tax, floored >= 0 per bucket for stacking)
  billCount: number; // count of non-credit-note invoices
  creditNoteCount: number;
}

export interface DailyPaymentRow {
  day: string; // YYYY-MM-DD in IST
  grossCollectedMinor: number;
  refundedMinor: number;
  netCollectedMinor: number;
  tipMinor: number;
  txCount: number;
}

export interface OverviewPoint {
  key: string;
  label: string;
  fullLabel: string;
  currentRevenueMinor: number;
  previousRevenueMinor: number;
  currentCollectedMinor: number;
  previousCollectedMinor: number;
  taxableMinor: number;
  taxMinor: number;
  discountMinor: number;
  refundMinor: number;
  netRevenueMinor: number;
  billCount: number;
}

export interface OverviewMovementTotals {
  netRevenueMinor: number;
  prevNetRevenueMinor: number;
  taxableMinor: number;
  prevTaxableMinor: number;
  taxMinor: number;
  prevTaxMinor: number;
  discountMinor: number;
  prevDiscountMinor: number;
  refundMinor: number;
  prevRefundMinor: number;
}

export interface OverviewWindowData {
  range: OverviewRangeKey;
  title: string;
  dateRangeLabel: string;
  compareLabel: string;
  insight: string;
  points: OverviewPoint[];
  kpis: {
    netRevenueMinor: number;
    prevNetRevenueMinor: number;
    netRevenueDeltaPct: number | null;
    netCollectedMinor: number;
    prevNetCollectedMinor: number;
    netCollectedDeltaPct: number | null;
    billCount: number;
    prevBillCount: number;
    avgBillMinor: number;
    discountsAndRefundsMinor: number;
    prevDiscountsAndRefundsMinor: number;
    discountsAndRefundsDeltaPct: number | null;
    discountMinor: number;
    refundMinor: number;
    creditNoteCount: number;
  };
  movements: OverviewMovementTotals;
}

export interface MonthlyChannelRow {
  month: string; // YYYY-MM in IST
  channelCode: string;
  netRevenueMinor: number;
  taxMinor: number;
  discountMinor: number;
  refundMinor: number;
  billCount: number;
}

export interface MonthlyTenderRow {
  month: string; // YYYY-MM in IST
  tenderType: string;
  collectedMinor: number;
  refundedMinor: number;
  tipMinor: number;
  txCount: number;
}

export interface ZReportRow {
  id: string;
  businessDate: string; // YYYY-MM-DD
  billCount: number;
  grandTotalSumMinor: number;
  taxTotalMinor: number;
  discountTotalMinor: number;
  expectedCashMinor: number;
  countedCashMinor: number;
  varianceMinor: number;
  closedByName: string;
}

export interface PeakHourRow {
  weekday: number; // PostgreSQL DOW: 0 = Sun, 1 = Mon ... 6 = Sat
  hour: number; // 0..23 in IST
  revenueMinor: number;
  billCount: number;
}

export interface PeakHourCell {
  weekday: string; // 'Mon'..'Sun'
  hour: string; // '8 AM'..'11 PM'
  weekdayIndex: number;
  hourIndex: number;
  revenueMinor: number;
  revenueRupees: number;
  billCount: number;
}

export interface CategoryRevenueRow {
  categoryName: string;
  revenueMinor: number;
  qtyThousandths: number;
}

export interface TopDishRow {
  itemName: string;
  categoryName: string;
  revenueMinor: number;
  qtyThousandths: number;
}

export interface TreemapNode {
  category: string;
  value: number; // rupees
  revenueMinor: number;
  qtyThousandths: number;
  sharePct: number;
}

export interface MonthlyRevenueBucket {
  month: string;
  label: string;
  fullLabel: string;
  isCurrent: boolean;
  channels: Record<string, number>;
  netRevenueMinor: number;
  taxMinor: number;
  discountMinor: number;
  refundMinor: number;
  billCount: number;
  changeMinor: number | null;
  changePct: number | null;
}

export interface RankedChannelsResult {
  seriesKeys: string[];
  labels: Record<string, string>;
  bucketOf: (code: string) => string;
}

export function toIstDateKey(value: Date | string): string {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function toIstMonthKey(value: Date | string): string {
  return toIstDateKey(value).slice(0, 7);
}

export function startOfIstDayUtc(ymd: string): Date {
  return new Date(`${ymd}T00:00:00+05:30`);
}

export function endOfIstDayUtc(ymd: string): Date {
  return new Date(`${ymd}T23:59:59.999+05:30`);
}

export function startOfIstMonthUtc(ym: string): Date {
  return new Date(`${ym}-01T00:00:00+05:30`);
}

export function addCalendarDays(ymd: string, delta: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

export function addCalendarMonths(ym: string, delta: number): string {
  const [yStr, mStr] = ym.split('-');
  const y = Number(yStr);
  const m = Number(mStr) - 1;
  const d = new Date(Date.UTC(y, m + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function formatMonthLabel(ym: string, style: 'short' | 'long' = 'short'): string {
  const d = new Date(`${ym}-01T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return ym;
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    month: style,
  }).format(d);
}

export function formatMonthYear(ym: string, style: 'short' | 'long' = 'short'): string {
  const d = new Date(`${ym}-01T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return ym;
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    month: style,
    year: 'numeric',
  }).format(d);
}

export function formatDayShort(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return ymd;
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
  }).format(d);
}

export function formatDayWeekday(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return ymd;
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(d);
}

export function formatCompactINR(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  const rupees = Math.abs(paise) / 100;
  if (rupees === 0) return '₹0';
  if (rupees >= 1_00_00_000) {
    const val = rupees / 1_00_00_000;
    return `${sign}₹${val >= 10 ? val.toFixed(0) : val.toFixed(1).replace(/\.0$/, '')}Cr`;
  }
  if (rupees >= 1_00_000) {
    const val = rupees / 1_00_000;
    return `${sign}₹${val >= 10 ? val.toFixed(0) : val.toFixed(1).replace(/\.0$/, '')}L`;
  }
  if (rupees >= 1_000) {
    const val = rupees / 1_000;
    return `${sign}₹${val >= 10 ? val.toFixed(0) : val.toFixed(1).replace(/\.0$/, '')}K`;
  }
  return `${sign}₹${Math.round(rupees)}`;
}

export function formatSignedINR(paise: number): string {
  if (paise === 0) return '₹0';
  const sign = paise > 0 ? '+' : '-';
  const rupees = Math.abs(paise) / 100;
  const formatted = new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: rupees % 1 === 0 ? 0 : 2,
    maximumFractionDigits: rupees % 1 === 0 ? 0 : 2,
  }).format(rupees);
  return `${sign}${formatted}`;
}

export function computePercentDelta(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

export function formatChannelLabel(code: string): string {
  const upper = (code || 'OTHER').toUpperCase();
  switch (upper) {
    case 'DINE_IN':
      return 'Dine-in';
    case 'TAKEAWAY':
      return 'Takeaway';
    case 'HOME_DELIVERY':
    case 'DELIVERY':
      return 'Delivery';
    case 'SWIGGY':
      return 'Swiggy';
    case 'ZOMATO':
      return 'Zomato';
    case 'COUNTER':
    case 'QSR':
      return 'Counter';
    case 'OTHER':
      return 'Other';
    default:
      return upper
        .toLowerCase()
        .split('_')
        .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
        .join(' ');
  }
}

export function formatTenderLabel(code: string): string {
  const upper = (code || 'OTHER').toUpperCase();
  switch (upper) {
    case 'UPI':
      return 'UPI';
    case 'CASH':
      return 'Cash';
    case 'CARD':
      return 'Card';
    case 'KHATA':
    case 'CREDIT':
    case 'HOUSE_CREDIT':
      return 'Khata';
    case 'WALLET':
      return 'Wallet';
    case 'ONLINE':
      return 'Online';
    default:
      return upper
        .toLowerCase()
        .split('_')
        .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
        .join(' ');
  }
}

export function rankTopChannels(
  rows: Array<{ channelCode: string; netRevenueMinor: number }>,
  maxSeries = 3,
): RankedChannelsResult {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const code = (row.channelCode || 'OTHER').toUpperCase();
    totals.set(code, (totals.get(code) ?? 0) + Math.max(0, row.netRevenueMinor));
  }
  const sorted = [...totals.entries()].sort((a, b) => b[1] - a[1]);
  const primary = sorted.slice(0, maxSeries).map(([code]) => code);
  const hasOther = sorted.length > maxSeries;
  const seriesKeys = hasOther ? [...primary, 'OTHER'] : primary;

  if (seriesKeys.length === 0) {
    seriesKeys.push('DINE_IN', 'TAKEAWAY', 'HOME_DELIVERY');
  }

  const primarySet = new Set(primary);
  const labels: Record<string, string> = {};
  for (const key of seriesKeys) {
    labels[key] = formatChannelLabel(key);
  }

  return {
    seriesKeys,
    labels,
    bucketOf: (code: string) => {
      const upper = (code || 'OTHER').toUpperCase();
      if (primarySet.has(upper)) return upper;
      return hasOther ? 'OTHER' : primary[0] ?? 'OTHER';
    },
  };
}

function sumRevenueRange(
  revMap: Map<string, DailyRevenueRow>,
  days: string[],
): Omit<DailyRevenueRow, 'day'> {
  let grossSalesMinor = 0;
  let taxMinor = 0;
  let discountMinor = 0;
  let refundMinor = 0;
  let netRevenueMinor = 0;
  let taxableMinor = 0;
  let billCount = 0;
  let creditNoteCount = 0;

  for (const day of days) {
    const row = revMap.get(day);
    if (!row) continue;
    grossSalesMinor += row.grossSalesMinor;
    taxMinor += row.taxMinor;
    discountMinor += row.discountMinor;
    refundMinor += row.refundMinor;
    netRevenueMinor += row.netRevenueMinor;
    taxableMinor += row.taxableMinor;
    billCount += row.billCount;
    creditNoteCount += row.creditNoteCount;
  }

  return {
    grossSalesMinor,
    taxMinor,
    discountMinor,
    refundMinor,
    netRevenueMinor,
    taxableMinor,
    billCount,
    creditNoteCount,
  };
}

function sumPaymentRange(
  payMap: Map<string, DailyPaymentRow>,
  days: string[],
): Omit<DailyPaymentRow, 'day'> {
  let grossCollectedMinor = 0;
  let refundedMinor = 0;
  let netCollectedMinor = 0;
  let tipMinor = 0;
  let txCount = 0;

  for (const day of days) {
    const row = payMap.get(day);
    if (!row) continue;
    grossCollectedMinor += row.grossCollectedMinor;
    refundedMinor += row.refundedMinor;
    netCollectedMinor += row.netCollectedMinor;
    tipMinor += row.tipMinor;
    txCount += row.txCount;
  }

  return { grossCollectedMinor, refundedMinor, netCollectedMinor, tipMinor, txCount };
}

function listDaysBetween(startYmd: string, count: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(addCalendarDays(startYmd, i));
  }
  return out;
}

function sumRevenueMonths(
  monthRevMap: Map<string, Omit<DailyRevenueRow, 'day'>>,
  months: string[],
): Omit<DailyRevenueRow, 'day'> {
  let grossSalesMinor = 0;
  let taxMinor = 0;
  let discountMinor = 0;
  let refundMinor = 0;
  let netRevenueMinor = 0;
  let taxableMinor = 0;
  let billCount = 0;
  let creditNoteCount = 0;

  for (const m of months) {
    const row = monthRevMap.get(m);
    if (!row) continue;
    grossSalesMinor += row.grossSalesMinor;
    taxMinor += row.taxMinor;
    discountMinor += row.discountMinor;
    refundMinor += row.refundMinor;
    netRevenueMinor += row.netRevenueMinor;
    taxableMinor += row.taxableMinor;
    billCount += row.billCount;
    creditNoteCount += row.creditNoteCount;
  }
  return {
    grossSalesMinor,
    taxMinor,
    discountMinor,
    refundMinor,
    netRevenueMinor,
    taxableMinor,
    billCount,
    creditNoteCount,
  };
}

function sumPaymentMonths(
  monthPayMap: Map<string, Omit<DailyPaymentRow, 'day'>>,
  months: string[],
): Omit<DailyPaymentRow, 'day'> {
  let grossCollectedMinor = 0;
  let refundedMinor = 0;
  let netCollectedMinor = 0;
  let tipMinor = 0;
  let txCount = 0;

  for (const m of months) {
    const row = monthPayMap.get(m);
    if (!row) continue;
    grossCollectedMinor += row.grossCollectedMinor;
    refundedMinor += row.refundedMinor;
    netCollectedMinor += row.netCollectedMinor;
    tipMinor += row.tipMinor;
    txCount += row.txCount;
  }
  return { grossCollectedMinor, refundedMinor, netCollectedMinor, tipMinor, txCount };
}

export function buildOverviewWindow(
  range: OverviewRangeKey,
  dailyRevenue: DailyRevenueRow[],
  dailyPayments: DailyPaymentRow[],
  now: Date = new Date(),
): OverviewWindowData {
  const todayYmd = toIstDateKey(now);
  const currentYm = todayYmd.slice(0, 7);

  const revMap = new Map<string, DailyRevenueRow>();
  for (const r of dailyRevenue) revMap.set(r.day, r);

  const payMap = new Map<string, DailyPaymentRow>();
  for (const p of dailyPayments) payMap.set(p.day, p);

  const points: OverviewPoint[] = [];
  let title = '';
  let dateRangeLabel = '';
  let compareLabel = '';
  let currRevTotals: Omit<DailyRevenueRow, 'day'>;
  let prevRevTotals: Omit<DailyRevenueRow, 'day'>;
  let currPayTotals: Omit<DailyPaymentRow, 'day'>;
  let prevPayTotals: Omit<DailyPaymentRow, 'day'>;

  if (range === '7d') {
    title = 'Last 7 days';
    const currStart = addCalendarDays(todayYmd, -6);
    const prevStart = addCalendarDays(todayYmd, -13);
    const currDays = listDaysBetween(currStart, 7);
    const prevDays = listDaysBetween(prevStart, 7);

    dateRangeLabel = `${formatDayShort(currDays[0])} – ${formatDayShort(currDays[6])}`;
    compareLabel = 'against previous 7 days';

    for (let i = 0; i < 7; i += 1) {
      const cDay = currDays[i];
      const pDay = prevDays[i];
      const cRev = revMap.get(cDay);
      const pRev = revMap.get(pDay);
      const cPay = payMap.get(cDay);
      const pPay = payMap.get(pDay);
      points.push({
        key: cDay,
        label: formatDayShort(cDay),
        fullLabel: formatDayWeekday(cDay),
        currentRevenueMinor: cRev?.netRevenueMinor ?? 0,
        previousRevenueMinor: pRev?.netRevenueMinor ?? 0,
        currentCollectedMinor: cPay?.netCollectedMinor ?? 0,
        previousCollectedMinor: pPay?.netCollectedMinor ?? 0,
        taxableMinor: Math.max(0, cRev?.taxableMinor ?? 0),
        taxMinor: Math.max(0, cRev?.taxMinor ?? 0),
        discountMinor: Math.max(0, cRev?.discountMinor ?? 0),
        refundMinor: Math.max(0, cRev?.refundMinor ?? 0),
        netRevenueMinor: cRev?.netRevenueMinor ?? 0,
        billCount: cRev?.billCount ?? 0,
      });
    }

    currRevTotals = sumRevenueRange(revMap, currDays);
    prevRevTotals = sumRevenueRange(revMap, prevDays);
    currPayTotals = sumPaymentRange(payMap, currDays);
    prevPayTotals = sumPaymentRange(payMap, prevDays);
  } else if (range === '4w') {
    title = 'Last 4 weeks';
    const currStart = addCalendarDays(todayYmd, -27);
    const prevStart = addCalendarDays(todayYmd, -55);
    const allCurrDays: string[] = [];
    const allPrevDays: string[] = [];

    for (let w = 0; w < 4; w += 1) {
      const cWeekDays = listDaysBetween(addCalendarDays(currStart, w * 7), 7);
      const pWeekDays = listDaysBetween(addCalendarDays(prevStart, w * 7), 7);
      allCurrDays.push(...cWeekDays);
      allPrevDays.push(...pWeekDays);

      const cRev = sumRevenueRange(revMap, cWeekDays);
      const pRev = sumRevenueRange(revMap, pWeekDays);
      const cPay = sumPaymentRange(payMap, cWeekDays);
      const pPay = sumPaymentRange(payMap, pWeekDays);

      points.push({
        key: `w-${w + 1}`,
        label: formatDayShort(cWeekDays[0]),
        fullLabel: `${formatDayShort(cWeekDays[0])} – ${formatDayShort(cWeekDays[6])}`,
        currentRevenueMinor: cRev.netRevenueMinor,
        previousRevenueMinor: pRev.netRevenueMinor,
        currentCollectedMinor: cPay.netCollectedMinor,
        previousCollectedMinor: pPay.netCollectedMinor,
        taxableMinor: Math.max(0, cRev.taxableMinor),
        taxMinor: Math.max(0, cRev.taxMinor),
        discountMinor: Math.max(0, cRev.discountMinor),
        refundMinor: Math.max(0, cRev.refundMinor),
        netRevenueMinor: cRev.netRevenueMinor,
        billCount: cRev.billCount,
      });
    }

    dateRangeLabel = `${formatDayShort(allCurrDays[0])} – ${formatDayShort(allCurrDays[allCurrDays.length - 1])}`;
    compareLabel = 'against previous 4 weeks';
    currRevTotals = sumRevenueRange(revMap, allCurrDays);
    prevRevTotals = sumRevenueRange(revMap, allPrevDays);
    currPayTotals = sumPaymentRange(payMap, allCurrDays);
    prevPayTotals = sumPaymentRange(payMap, allPrevDays);
  } else {
    title = 'Last 12 months';
    const monthRevMap = new Map<string, Omit<DailyRevenueRow, 'day'>>();
    for (const row of dailyRevenue) {
      const m = row.day.slice(0, 7);
      const prev = monthRevMap.get(m) ?? {
        grossSalesMinor: 0,
        taxMinor: 0,
        discountMinor: 0,
        refundMinor: 0,
        netRevenueMinor: 0,
        taxableMinor: 0,
        billCount: 0,
        creditNoteCount: 0,
      };
      monthRevMap.set(m, {
        grossSalesMinor: prev.grossSalesMinor + row.grossSalesMinor,
        taxMinor: prev.taxMinor + row.taxMinor,
        discountMinor: prev.discountMinor + row.discountMinor,
        refundMinor: prev.refundMinor + row.refundMinor,
        netRevenueMinor: prev.netRevenueMinor + row.netRevenueMinor,
        taxableMinor: prev.taxableMinor + row.taxableMinor,
        billCount: prev.billCount + row.billCount,
        creditNoteCount: prev.creditNoteCount + row.creditNoteCount,
      });
    }

    const monthPayMap = new Map<string, Omit<DailyPaymentRow, 'day'>>();
    for (const row of dailyPayments) {
      const m = row.day.slice(0, 7);
      const prev = monthPayMap.get(m) ?? {
        grossCollectedMinor: 0,
        refundedMinor: 0,
        netCollectedMinor: 0,
        tipMinor: 0,
        txCount: 0,
      };
      monthPayMap.set(m, {
        grossCollectedMinor: prev.grossCollectedMinor + row.grossCollectedMinor,
        refundedMinor: prev.refundedMinor + row.refundedMinor,
        netCollectedMinor: prev.netCollectedMinor + row.netCollectedMinor,
        tipMinor: prev.tipMinor + row.tipMinor,
        txCount: prev.txCount + row.txCount,
      });
    }

    const currMonths: string[] = [];
    const prevMonths: string[] = [];
    for (let i = 11; i >= 0; i -= 1) {
      currMonths.push(addCalendarMonths(currentYm, -i));
      prevMonths.push(addCalendarMonths(currentYm, -i - 12));
    }

    for (let i = 0; i < 12; i += 1) {
      const cm = currMonths[i];
      const pm = prevMonths[i];
      const cRev = monthRevMap.get(cm);
      const pRev = monthRevMap.get(pm);
      const cPay = monthPayMap.get(cm);
      const pPay = monthPayMap.get(pm);

      points.push({
        key: cm,
        label: formatMonthLabel(cm),
        fullLabel: formatMonthYear(cm, 'long'),
        currentRevenueMinor: cRev?.netRevenueMinor ?? 0,
        previousRevenueMinor: pRev?.netRevenueMinor ?? 0,
        currentCollectedMinor: cPay?.netCollectedMinor ?? 0,
        previousCollectedMinor: pPay?.netCollectedMinor ?? 0,
        taxableMinor: Math.max(0, cRev?.taxableMinor ?? 0),
        taxMinor: Math.max(0, cRev?.taxMinor ?? 0),
        discountMinor: Math.max(0, cRev?.discountMinor ?? 0),
        refundMinor: Math.max(0, cRev?.refundMinor ?? 0),
        netRevenueMinor: cRev?.netRevenueMinor ?? 0,
        billCount: cRev?.billCount ?? 0,
      });
    }

    dateRangeLabel = `${formatMonthYear(currMonths[0])} – ${formatMonthYear(currMonths[11])}`;
    compareLabel = 'against prior 12 months';
    currRevTotals = sumRevenueMonths(monthRevMap, currMonths);
    prevRevTotals = sumRevenueMonths(monthRevMap, prevMonths);
    currPayTotals = sumPaymentMonths(monthPayMap, currMonths);
    prevPayTotals = sumPaymentMonths(monthPayMap, prevMonths);
  }

  // Derive concise peak insight similar to reference screen
  const positivePoints = points.filter((p) => p.currentRevenueMinor > 0);
  let insight = 'No billed sales recorded in this period yet.';
  if (positivePoints.length > 0 && currRevTotals.netRevenueMinor > 0) {
    const peak = positivePoints.reduce((best, p) =>
      p.currentRevenueMinor > best.currentRevenueMinor ? p : best,
    );
    const share = Math.round((peak.currentRevenueMinor / currRevTotals.netRevenueMinor) * 100);
    const unit = range === '7d' ? 'days' : range === '4w' ? 'weeks' : 'months';
    insight = `${peak.fullLabel} led with ${share}% of net sales across ${positivePoints.length} active ${unit}.`;
  }

  const discountsAndRefundsMinor = currRevTotals.discountMinor + currRevTotals.refundMinor;
  const prevDiscountsAndRefundsMinor = prevRevTotals.discountMinor + prevRevTotals.refundMinor;

  return {
    range,
    title,
    dateRangeLabel,
    compareLabel,
    insight,
    points,
    kpis: {
      netRevenueMinor: currRevTotals.netRevenueMinor,
      prevNetRevenueMinor: prevRevTotals.netRevenueMinor,
      netRevenueDeltaPct: computePercentDelta(
        currRevTotals.netRevenueMinor,
        prevRevTotals.netRevenueMinor,
      ),
      netCollectedMinor: currPayTotals.netCollectedMinor,
      prevNetCollectedMinor: prevPayTotals.netCollectedMinor,
      netCollectedDeltaPct: computePercentDelta(
        currPayTotals.netCollectedMinor,
        prevPayTotals.netCollectedMinor,
      ),
      billCount: currRevTotals.billCount,
      prevBillCount: prevRevTotals.billCount,
      avgBillMinor:
        currRevTotals.billCount > 0
          ? Math.round(currRevTotals.netRevenueMinor / currRevTotals.billCount)
          : 0,
      discountsAndRefundsMinor,
      prevDiscountsAndRefundsMinor,
      discountsAndRefundsDeltaPct: computePercentDelta(
        discountsAndRefundsMinor,
        prevDiscountsAndRefundsMinor,
      ),
      discountMinor: currRevTotals.discountMinor,
      refundMinor: currRevTotals.refundMinor,
      creditNoteCount: currRevTotals.creditNoteCount,
    },
    movements: {
      netRevenueMinor: currRevTotals.netRevenueMinor,
      prevNetRevenueMinor: prevRevTotals.netRevenueMinor,
      taxableMinor: Math.max(0, currRevTotals.taxableMinor),
      prevTaxableMinor: Math.max(0, prevRevTotals.taxableMinor),
      taxMinor: Math.max(0, currRevTotals.taxMinor),
      prevTaxMinor: Math.max(0, prevRevTotals.taxMinor),
      discountMinor: Math.max(0, currRevTotals.discountMinor),
      prevDiscountMinor: Math.max(0, prevRevTotals.discountMinor),
      refundMinor: Math.max(0, currRevTotals.refundMinor),
      prevRefundMinor: Math.max(0, prevRevTotals.refundMinor),
    },
  };
}

export function rangeMonthCount(range: ReportsRangeKey): number {
  if (range === '3m') return 3;
  if (range === '6m') return 6;
  return 12;
}

export function buildMonthlyRevenueSummary(
  rows: MonthlyChannelRow[],
  monthCount: number,
  now: Date = new Date(),
): {
  months: MonthlyRevenueBucket[];
  channels: RankedChannelsResult;
  dateRangeLabel: string;
  totals: {
    netRevenueMinor: number;
    taxMinor: number;
    discountMinor: number;
    refundMinor: number;
    billCount: number;
    channels: Record<string, number>;
  };
} {
  const currentYm = toIstMonthKey(now);
  const allMonths: string[] = [];
  for (let i = monthCount - 1; i >= 0; i -= 1) {
    allMonths.push(addCalendarMonths(currentYm, -i));
  }
  const prevMonthKey = addCalendarMonths(allMonths[0], -1);
  const monthSet = new Set(allMonths);

  const visibleRows = rows.filter((r) => monthSet.has(r.month));
  const channels = rankTopChannels(visibleRows, 3);

  const bucketMap = new Map<
    string,
    {
      channels: Record<string, number>;
      netRevenueMinor: number;
      taxMinor: number;
      discountMinor: number;
      refundMinor: number;
      billCount: number;
    }
  >();

  const ensureBucket = (month: string) => {
    let b = bucketMap.get(month);
    if (!b) {
      const chInit: Record<string, number> = {};
      for (const k of channels.seriesKeys) chInit[k] = 0;
      b = {
        channels: chInit,
        netRevenueMinor: 0,
        taxMinor: 0,
        discountMinor: 0,
        refundMinor: 0,
        billCount: 0,
      };
      bucketMap.set(month, b);
    }
    return b;
  };

  for (const row of rows) {
    if (!monthSet.has(row.month) && row.month !== prevMonthKey) continue;
    const b = ensureBucket(row.month);
    const key = channels.bucketOf(row.channelCode);
    b.channels[key] = (b.channels[key] ?? 0) + row.netRevenueMinor;
    b.netRevenueMinor += row.netRevenueMinor;
    b.taxMinor += row.taxMinor;
    b.discountMinor += row.discountMinor;
    b.refundMinor += row.refundMinor;
    b.billCount += row.billCount;
  }

  const totalChannels: Record<string, number> = {};
  for (const k of channels.seriesKeys) totalChannels[k] = 0;

  let totalNet = 0;
  let totalTax = 0;
  let totalDiscount = 0;
  let totalRefund = 0;
  let totalBills = 0;

  const months: MonthlyRevenueBucket[] = allMonths.map((ym, idx) => {
    const b = ensureBucket(ym);
    const prevKey = idx === 0 ? prevMonthKey : allMonths[idx - 1];
    const prevBucket = bucketMap.get(prevKey);
    const hasPrevData = prevBucket !== undefined && (prevBucket.netRevenueMinor !== 0 || prevBucket.billCount > 0);
    const changeMinor = hasPrevData ? b.netRevenueMinor - prevBucket.netRevenueMinor : null;
    const changePct = hasPrevData
      ? computePercentDelta(b.netRevenueMinor, prevBucket.netRevenueMinor)
      : null;

    totalNet += b.netRevenueMinor;
    totalTax += b.taxMinor;
    totalDiscount += b.discountMinor;
    totalRefund += b.refundMinor;
    totalBills += b.billCount;
    for (const k of channels.seriesKeys) {
      totalChannels[k] = (totalChannels[k] ?? 0) + (b.channels[k] ?? 0);
    }

    return {
      month: ym,
      label: formatMonthLabel(ym),
      fullLabel: formatMonthYear(ym, 'long'),
      isCurrent: ym === currentYm,
      channels: { ...b.channels },
      netRevenueMinor: b.netRevenueMinor,
      taxMinor: b.taxMinor,
      discountMinor: b.discountMinor,
      refundMinor: b.refundMinor,
      billCount: b.billCount,
      changeMinor,
      changePct,
    };
  });

  const firstLabel = formatMonthYear(allMonths[0]);
  const lastLabel = formatMonthYear(allMonths[allMonths.length - 1]);
  const currentMonthName = formatMonthLabel(currentYm, 'long');

  return {
    months,
    channels,
    dateRangeLabel: `${firstLabel} – ${lastLabel}, ${currentMonthName} so far`,
    totals: {
      netRevenueMinor: totalNet,
      taxMinor: totalTax,
      discountMinor: totalDiscount,
      refundMinor: totalRefund,
      billCount: totalBills,
      channels: totalChannels,
    },
  };
}

export function buildTenderSummary(
  rows: MonthlyTenderRow[],
  monthCount: number,
  now: Date = new Date(),
) {
  const currentYm = toIstMonthKey(now);
  const allMonths: string[] = [];
  for (let i = monthCount - 1; i >= 0; i -= 1) {
    allMonths.push(addCalendarMonths(currentYm, -i));
  }
  const monthSet = new Set(allMonths);
  const filtered = rows.filter((r) => monthSet.has(r.month));

  const tenderMap = new Map<
    string,
    {
      tenderType: string;
      label: string;
      collectedMinor: number;
      refundedMinor: number;
      netMinor: number;
      tipMinor: number;
      txCount: number;
    }
  >();

  let totalCollectedMinor = 0;
  let totalRefundedMinor = 0;
  let totalTipsMinor = 0;
  let totalTxCount = 0;

  for (const r of filtered) {
    const code = (r.tenderType || 'OTHER').toUpperCase();
    const prev = tenderMap.get(code) ?? {
      tenderType: code,
      label: formatTenderLabel(code),
      collectedMinor: 0,
      refundedMinor: 0,
      netMinor: 0,
      tipMinor: 0,
      txCount: 0,
    };
    const net = r.collectedMinor - r.refundedMinor;
    prev.collectedMinor += r.collectedMinor;
    prev.refundedMinor += r.refundedMinor;
    prev.netMinor += net;
    prev.tipMinor += r.tipMinor;
    prev.txCount += r.txCount;
    tenderMap.set(code, prev);

    totalCollectedMinor += r.collectedMinor;
    totalRefundedMinor += r.refundedMinor;
    totalTipsMinor += r.tipMinor;
    totalTxCount += r.txCount;
  }

  const byTender = [...tenderMap.values()]
    .sort((a, b) => b.netMinor - a.netMinor)
    .map((t) => ({
      ...t,
      sharePct:
        totalCollectedMinor - totalRefundedMinor > 0
          ? Math.round((Math.max(0, t.netMinor) / (totalCollectedMinor - totalRefundedMinor)) * 1000) / 10
          : 0,
    }));

  const tenderKeys = byTender.slice(0, 4).map((t) => t.tenderType);
  const keySet = new Set(tenderKeys);

  const monthlySeries = allMonths.map((ym) => {
    const point: Record<string, string | number> = {
      month: ym,
      label: formatMonthLabel(ym),
      fullLabel: formatMonthYear(ym, 'long'),
    };
    for (const k of tenderKeys) point[k] = 0;

    for (const r of filtered) {
      if (r.month !== ym) continue;
      const code = (r.tenderType || 'OTHER').toUpperCase();
      if (keySet.has(code)) {
        point[code] = Number(point[code] ?? 0) + Math.max(0, r.collectedMinor - r.refundedMinor);
      }
    }
    return point;
  });

  return {
    months: allMonths,
    dateRangeLabel: `${formatMonthYear(allMonths[0])} – ${formatMonthYear(allMonths[allMonths.length - 1])}`,
    byTender,
    tenderKeys,
    monthlySeries,
    totals: {
      totalCollectedMinor,
      totalRefundedMinor,
      netSettlementMinor: totalCollectedMinor - totalRefundedMinor,
      totalTipsMinor,
      totalTxCount,
      topTender: byTender[0] ?? null,
    },
  };
}

const minorToRupees = (minor: number) => (minor / 100).toFixed(2);

export function buildRevenueCsv(
  months: MonthlyRevenueBucket[],
  channels: RankedChannelsResult,
): string {
  const headers = [
    'Month',
    'Status',
    ...channels.seriesKeys.map((k) => channels.labels[k] ?? k),
    'Net Revenue (INR)',
    'Tax GST (INR)',
    'Discounts (INR)',
    'Refunds / CN (INR)',
    'Bills',
    'Change (INR)',
  ];
  const lines = [headers.map(csvEscape).join(',')];
  for (const m of [...months].reverse()) {
    lines.push(
      [
        m.fullLabel,
        m.isCurrent ? 'In progress' : 'Closed',
        ...channels.seriesKeys.map((k) => minorToRupees(m.channels[k] ?? 0)),
        minorToRupees(m.netRevenueMinor),
        minorToRupees(m.taxMinor),
        minorToRupees(m.discountMinor),
        minorToRupees(m.refundMinor),
        String(m.billCount),
        m.changeMinor === null ? '' : minorToRupees(m.changeMinor),
      ]
        .map(csvEscape)
        .join(','),
    );
  }
  return lines.join('\r\n');
}

export function buildTendersCsv(
  tenders: Array<{
    label: string;
    txCount: number;
    collectedMinor: number;
    refundedMinor: number;
    tipMinor: number;
    netMinor: number;
    sharePct: number;
  }>,
): string {
  const headers = [
    'Tender',
    'Transactions',
    'Collected (INR)',
    'Refunds (INR)',
    'Tips (INR)',
    'Net Settlement (INR)',
    'Share (%)',
  ];
  const lines = [headers.map(csvEscape).join(',')];
  for (const t of tenders) {
    lines.push(
      [
        t.label,
        String(t.txCount),
        minorToRupees(t.collectedMinor),
        minorToRupees(t.refundedMinor),
        minorToRupees(t.tipMinor),
        minorToRupees(t.netMinor),
        t.sharePct.toFixed(1),
      ]
        .map(csvEscape)
        .join(','),
    );
  }
  return lines.join('\r\n');
}

export function buildZReportsCsv(reports: ZReportRow[]): string {
  const headers = [
    'Business Date',
    'Bills',
    'Sales (INR)',
    'Tax (INR)',
    'Discounts (INR)',
    'Expected Cash (INR)',
    'Counted Cash (INR)',
    'Variance (INR)',
    'Closed By',
  ];
  const lines = [headers.map(csvEscape).join(',')];
  for (const z of reports) {
    lines.push(
      [
        z.businessDate,
        String(z.billCount),
        minorToRupees(z.grandTotalSumMinor),
        minorToRupees(z.taxTotalMinor),
        minorToRupees(z.discountTotalMinor),
        minorToRupees(z.expectedCashMinor),
        minorToRupees(z.countedCashMinor),
        minorToRupees(z.varianceMinor),
        z.closedByName || '',
      ]
        .map(csvEscape)
        .join(','),
    );
  }
  return lines.join('\r\n');
}

const WEEKDAY_ORDER = [
  { dow: 1, label: 'Mon' },
  { dow: 2, label: 'Tue' },
  { dow: 3, label: 'Wed' },
  { dow: 4, label: 'Thu' },
  { dow: 5, label: 'Fri' },
  { dow: 6, label: 'Sat' },
  { dow: 0, label: 'Sun' },
] as const;

export function formatHourLabel(hour24: number): string {
  const h = ((hour24 % 24) + 24) % 24;
  if (h === 0) return '12 AM';
  if (h === 12) return '12 PM';
  return h < 12 ? `${h} AM` : `${h - 12} PM`;
}

export function buildPeakHoursMatrix(
  rows: PeakHourRow[],
  defaultStartHour = 9,
  defaultEndHour = 23,
): { cells: PeakHourCell[]; weekdays: string[]; hours: string[]; peakLabel: string | null } {
  const lookup = new Map<string, PeakHourRow>();
  let minHour = defaultStartHour;
  let maxHour = defaultEndHour;

  for (const r of rows) {
    if (r.revenueMinor > 0 || r.billCount > 0) {
      minHour = Math.min(minHour, r.hour);
      maxHour = Math.max(maxHour, r.hour);
    }
    lookup.set(`${r.weekday}:${r.hour}`, r);
  }

  const hours: string[] = [];
  for (let h = minHour; h <= maxHour; h += 1) {
    hours.push(formatHourLabel(h));
  }

  const cells: PeakHourCell[] = [];
  let best: PeakHourCell | null = null;

  for (const w of WEEKDAY_ORDER) {
    for (let h = minHour; h <= maxHour; h += 1) {
      const hit = lookup.get(`${w.dow}:${h}`);
      const rev = hit ? Math.max(0, hit.revenueMinor) : 0;
      const bills = hit ? hit.billCount : 0;
      const cell: PeakHourCell = {
        weekday: w.label,
        hour: formatHourLabel(h),
        weekdayIndex: w.dow,
        hourIndex: h,
        revenueMinor: rev,
        revenueRupees: rev / 100,
        billCount: bills,
      };
      cells.push(cell);
      if (rev > 0 && (!best || rev > best.revenueMinor)) {
        best = cell;
      }
    }
  }

  return {
    cells,
    weekdays: WEEKDAY_ORDER.map((w) => w.label),
    hours,
    peakLabel: best ? `${best.weekday} · ${best.hour}` : null,
  };
}

export function buildCategoryTreemapNodes(
  rows: CategoryRevenueRow[],
  maxNodes = 8,
): TreemapNode[] {
  const positive = rows
    .filter((r) => r.revenueMinor > 0)
    .map((r) => ({
      categoryName: r.categoryName?.trim() || 'Uncategorized',
      revenueMinor: r.revenueMinor,
      qtyThousandths: r.qtyThousandths,
    }))
    .sort((a, b) => b.revenueMinor - a.revenueMinor);

  if (positive.length === 0) return [];

  const totalMinor = positive.reduce((sum, r) => sum + r.revenueMinor, 0);
  const top = positive.slice(0, maxNodes);
  const tail = positive.slice(maxNodes);

  if (tail.length > 0) {
    top.push({
      categoryName: 'Other',
      revenueMinor: tail.reduce((s, r) => s + r.revenueMinor, 0),
      qtyThousandths: tail.reduce((s, r) => s + r.qtyThousandths, 0),
    });
  }

  return top.map((r) => ({
    category: r.categoryName,
    value: r.revenueMinor / 100,
    revenueMinor: r.revenueMinor,
    qtyThousandths: r.qtyThousandths,
    sharePct: totalMinor > 0 ? Math.round((r.revenueMinor / totalMinor) * 1000) / 10 : 0,
  }));
}

export function buildSparklineValues(values: number[], maxPoints = 12): number[] {
  const slice = values.slice(-maxPoints);
  return slice.map((v) => (Number.isFinite(v) ? v : 0));
}
