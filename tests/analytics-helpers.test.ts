import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addCalendarDays,
  addCalendarMonths,
  buildMonthlyRevenueSummary,
  buildCategoryTreemapNodes,
  buildOverviewWindow,
  buildPeakHoursMatrix,
  buildRevenueCsv,
  buildSparklineValues,
  buildTenderSummary,
  buildTendersCsv,
  buildZReportsCsv,
  computePercentDelta,
  formatCompactINR,
  formatHourLabel,
  rankTopChannels,
  toIstDateKey,
  toIstMonthKey,
  type DailyPaymentRow,
  type DailyRevenueRow,
  type MonthlyChannelRow,
} from '../src/lib/analytics-helpers.ts';

test('IST date and month keys handle +05:30 rollover properly', () => {
  // 2026-12-31 18:30:00Z == 2027-01-01 00:00:00 IST
  assert.equal(toIstDateKey('2026-12-31T18:29:59Z'), '2026-12-31');
  assert.equal(toIstDateKey('2026-12-31T18:30:00Z'), '2027-01-01');
  assert.equal(toIstMonthKey('2026-12-31T18:30:00Z'), '2027-01');
  assert.equal(addCalendarDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addCalendarMonths('2027-01', -1), '2026-12');
});

test('formatCompactINR formats rupees, thousands, lakhs, and crores cleanly', () => {
  assert.equal(formatCompactINR(0), '₹0');
  assert.equal(formatCompactINR(85000), '₹850');
  assert.equal(formatCompactINR(125000), '₹1.3K');
  assert.equal(formatCompactINR(1500000), '₹15K');
  assert.equal(formatCompactINR(24000000), '₹2.4L');
  assert.equal(formatCompactINR(1200000000), '₹1.2Cr');
  assert.equal(formatCompactINR(-250000), '-₹2.5K');
});

test('computePercentDelta handles zero baselines safely', () => {
  assert.equal(computePercentDelta(0, 0), null);
  assert.equal(computePercentDelta(500, 0), null);
  assert.equal(computePercentDelta(125, 100), 25);
  assert.equal(computePercentDelta(75, 100), -25);
});

test('rankTopChannels keeps top 3 and folds the rest into OTHER', () => {
  const result = rankTopChannels([
    { channelCode: 'DINE_IN', netRevenueMinor: 50000 },
    { channelCode: 'TAKEAWAY', netRevenueMinor: 30000 },
    { channelCode: 'HOME_DELIVERY', netRevenueMinor: 20000 },
    { channelCode: 'SWIGGY', netRevenueMinor: 10000 },
    { channelCode: 'ZOMATO', netRevenueMinor: 5000 },
  ]);
  assert.deepEqual(result.seriesKeys, ['DINE_IN', 'TAKEAWAY', 'HOME_DELIVERY', 'OTHER']);
  assert.equal(result.bucketOf('SWIGGY'), 'OTHER');
  assert.equal(result.bucketOf('DINE_IN'), 'DINE_IN');
});

test('buildOverviewWindow aligns 7d current vs previous period and derives insight', () => {
  const now = new Date('2027-01-02T10:00:00Z'); // 2027-01-02 IST
  const dailyRev: DailyRevenueRow[] = [
    {
      day: '2027-01-02',
      grossSalesMinor: 200000,
      taxMinor: 10000,
      discountMinor: 5000,
      refundMinor: 2000,
      netRevenueMinor: 198000,
      taxableMinor: 188000,
      billCount: 4,
      creditNoteCount: 1,
    },
    {
      day: '2026-12-26', // previous 7d window (Dec 20 - Dec 26)
      grossSalesMinor: 100000,
      taxMinor: 5000,
      discountMinor: 0,
      refundMinor: 0,
      netRevenueMinor: 100000,
      taxableMinor: 95000,
      billCount: 2,
      creditNoteCount: 0,
    },
  ];
  const dailyPay: DailyPaymentRow[] = [
    {
      day: '2027-01-02',
      grossCollectedMinor: 200000,
      refundedMinor: 2000,
      netCollectedMinor: 198000,
      tipMinor: 1000,
      txCount: 4,
    },
    {
      day: '2026-12-26',
      grossCollectedMinor: 100000,
      refundedMinor: 0,
      netCollectedMinor: 100000,
      tipMinor: 0,
      txCount: 2,
    },
  ];

  const win = buildOverviewWindow('7d', dailyRev, dailyPay, now);
  assert.equal(win.points.length, 7);
  assert.equal(win.kpis.netRevenueMinor, 198000);
  assert.equal(win.kpis.prevNetRevenueMinor, 100000);
  assert.equal(win.kpis.netRevenueDeltaPct, 98);
  assert.equal(win.kpis.discountsAndRefundsMinor, 7000);
  assert.equal(win.kpis.avgBillMinor, 49500);
  assert.match(win.insight, /100%/);
});

test('buildMonthlyRevenueSummary computes change delta and flags current month', () => {
  const now = new Date('2027-01-02T10:00:00Z');
  const rows: MonthlyChannelRow[] = [
    { month: '2026-11', channelCode: 'DINE_IN', netRevenueMinor: 100000, taxMinor: 5000, discountMinor: 0, refundMinor: 0, billCount: 10 },
    { month: '2026-12', channelCode: 'DINE_IN', netRevenueMinor: 150000, taxMinor: 7500, discountMinor: 0, refundMinor: 0, billCount: 15 },
    { month: '2027-01', channelCode: 'DINE_IN', netRevenueMinor: 50000, taxMinor: 2500, discountMinor: 500, refundMinor: 0, billCount: 5 },
  ];
  const summary = buildMonthlyRevenueSummary(rows, 3, now);
  assert.equal(summary.months.length, 3);
  assert.equal(summary.months[2].isCurrent, true);
  assert.equal(summary.months[1].changeMinor, 50000);
  assert.equal(summary.months[2].changeMinor, -100000);
  assert.equal(summary.totals.netRevenueMinor, 300000);
});

test('buildTenderSummary aggregates shares and monthly series accurately', () => {
  const now = new Date('2027-01-02T10:00:00Z');
  const res = buildTenderSummary(
    [
      { month: '2027-01', tenderType: 'UPI', collectedMinor: 75000, refundedMinor: 0, tipMinor: 0, txCount: 5 },
      { month: '2027-01', tenderType: 'CASH', collectedMinor: 30000, refundedMinor: 5000, tipMinor: 0, txCount: 2 },
    ],
    3,
    now,
  );
  assert.equal(res.totals.netSettlementMinor, 100000);
  assert.equal(res.byTender[0].tenderType, 'UPI');
  assert.equal(res.byTender[0].sharePct, 75);
  assert.equal(res.byTender[1].sharePct, 25);
});

test('CSV builders escape formulas safely', () => {
  const now = new Date('2027-01-02T10:00:00Z');
  const summary = buildMonthlyRevenueSummary([], 3, now);
  const revCsv = buildRevenueCsv(summary.months, summary.channels);
  assert.match(revCsv, /Net Revenue \(INR\)/);

  const tenderCsv = buildTendersCsv([
    { label: 'UPI', txCount: 2, collectedMinor: 10000, refundedMinor: 0, tipMinor: 0, netMinor: 10000, sharePct: 100 },
  ]);
  assert.match(tenderCsv, /100\.0/);

  const zCsv = buildZReportsCsv([
    {
      id: 'z1',
      businessDate: '2027-01-01',
      billCount: 5,
      grandTotalSumMinor: 50000,
      taxTotalMinor: 2500,
      discountTotalMinor: 0,
      expectedCashMinor: 20000,
      countedCashMinor: 19900,
      varianceMinor: -100,
      closedByName: '=SUM(A1)',
    },
  ]);
  assert.match(zCsv, /'=SUM\(A1\)/);
});

test('buildPeakHoursMatrix maps DOW x hour and detects peak slot', () => {
  assert.equal(formatHourLabel(0), '12 AM');
  assert.equal(formatHourLabel(12), '12 PM');
  assert.equal(formatHourLabel(20), '8 PM');

  const matrix = buildPeakHoursMatrix(
    [
      { weekday: 6, hour: 20, revenueMinor: 450000, billCount: 18 },
      { weekday: 1, hour: 13, revenueMinor: 120000, billCount: 6 },
    ],
    9,
    23,
  );
  assert.equal(matrix.weekdays[0], 'Mon');
  assert.equal(matrix.weekdays[6], 'Sun');
  assert.equal(matrix.hours.length, 15);
  assert.equal(matrix.cells.length, 7 * 15);
  assert.equal(matrix.peakLabel, 'Sat · 8 PM');
});

test('buildCategoryTreemapNodes folds tail into Other and computes share', () => {
  const nodes = buildCategoryTreemapNodes(
    [
      { categoryName: 'Mains', revenueMinor: 50000, qtyThousandths: 5000 },
      { categoryName: 'Starters', revenueMinor: 30000, qtyThousandths: 4000 },
      { categoryName: 'Drinks', revenueMinor: 15000, qtyThousandths: 6000 },
      { categoryName: 'Desserts', revenueMinor: 5000, qtyThousandths: 1000 },
    ],
    2,
  );
  assert.equal(nodes.length, 3);
  assert.equal(nodes[2].category, 'Other');
  assert.equal(nodes[2].revenueMinor, 20000);
  assert.equal(nodes[0].sharePct, 50);
  assert.deepEqual(buildSparklineValues([1, 2, Number.NaN, 4], 3), [2, 0, 4]);
});
