import { and, count, desc, eq, gte, lte, ne, sql } from 'drizzle-orm';
import {
  addonGroups,
  cashShifts,
  customers,
  dayEndReports,
  inventoryItems,
  invoices,
  kitchenOrderTickets,
  menuCategories,
  menuItems,
  orderItems,
  orders,
  payments,
  purchaseOrders,
  wastageLogs,
} from '@/db/schema';
import { withTenantTx } from '@/db/rls';
import { computeCostMinorFromBase } from '@/lib/inventory-settings';
import type { GstInvoiceInput } from '@/lib/gst-report-helpers';
import {
  addCalendarDays,
  addCalendarMonths,
  startOfIstDayUtc,
  startOfIstMonthUtc,
  toIstDateKey,
  toIstMonthKey,
  type CategoryRevenueRow,
  type DailyPaymentRow,
  type DailyRevenueRow,
  type MonthlyChannelRow,
  type MonthlyTenderRow,
  type PeakHourRow,
  type TopDishRow,
  type ZReportRow,
} from '@/lib/analytics-helpers';

export interface RevenueAlertSummary {
  unpaidInvoiceCount: number;
  unpaidDueMinor: number;
  openShiftCount: number;
  openShiftOldestAt: string | null;
  varianceReportCount: number;
  netVarianceMinor: number;
  creditNoteCount30d: number;
  creditNoteTotalMinor30d: number;
}

export interface RecentClosureItem {
  id: string;
  businessDate: string;
  billCount: number;
  grandTotalSumMinor: number;
  varianceMinor: number;
  closedByName: string;
}

export interface RecentInvoiceItem {
  id: string;
  invoiceNumber: string;
  invoiceType: string;
  status: string;
  grandTotalMinor: number;
  createdAt: string;
}

export interface OverviewAnalyticsPayload {
  generatedAtIso: string;
  dailyRevenue: DailyRevenueRow[];
  dailyPayments: DailyPaymentRow[];
  alerts: RevenueAlertSummary;
  recentClosures: RecentClosureItem[];
  recentInvoices: RecentInvoiceItem[];
}

export interface ReportsHubPayload {
  generatedAtIso: string;
  monthlyChannels: MonthlyChannelRow[];
  monthlyTenders: MonthlyTenderRow[];
  zReports: ZReportRow[];
  peakHours: PeakHourRow[];
  topDishes: TopDishRow[];
  categoryRevenue: CategoryRevenueRow[];
}

export async function loadOverviewAnalytics(
  tenantId: string,
  outletId: string,
  now: Date = new Date(),
): Promise<OverviewAnalyticsPayload> {
  const currentYm = toIstMonthKey(now);
  const todayYmd = toIstDateKey(now);
  // 24 full IST months (current + 23 prior) covers 12M vs prior 12M, 4W vs prior 4W, and 7D vs prior 7D
  const windowStartUtc = startOfIstMonthUtc(addCalendarMonths(currentYm, -23));
  const thirtyDaysAgoUtc = startOfIstDayUtc(addCalendarDays(todayYmd, -29));
  const thirtyDaysAgoYmd = addCalendarDays(todayYmd, -29);

  return withTenantTx(tenantId, async (tx) => {
    const revDayExpr = sql<string>`to_char(${invoices.createdAt} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')`;
    const payDayExpr = sql<string>`to_char(${payments.createdAt} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')`;

    const [
      revRows,
      payRows,
      unpaidRowArr,
      openShiftRowArr,
      varianceRowArr,
      creditNote30dArr,
      recentClosuresRows,
      recentInvoicesRows,
    ] = await Promise.all([
      tx
        .select({
          day: revDayExpr,
          grossSalesMinor: sql<string>`COALESCE(SUM(CASE WHEN ${invoices.invoiceType} <> 'CREDIT_NOTE' THEN ${invoices.grandTotalMinor} ELSE 0 END), 0)::text`,
          refundMinor: sql<string>`COALESCE(SUM(CASE WHEN ${invoices.invoiceType} = 'CREDIT_NOTE' THEN ${invoices.grandTotalMinor} ELSE 0 END), 0)::text`,
          netRevenueMinor: sql<string>`COALESCE(SUM(CASE WHEN ${invoices.invoiceType} = 'CREDIT_NOTE' THEN -${invoices.grandTotalMinor} ELSE ${invoices.grandTotalMinor} END), 0)::text`,
          taxMinor: sql<string>`COALESCE(SUM(CASE WHEN ${invoices.invoiceType} = 'CREDIT_NOTE' THEN -${invoices.taxMinor} ELSE ${invoices.taxMinor} END), 0)::text`,
          discountMinor: sql<string>`COALESCE(SUM(CASE WHEN ${invoices.invoiceType} = 'CREDIT_NOTE' THEN -${invoices.discountMinor} ELSE ${invoices.discountMinor} END), 0)::text`,
          billCount: sql<number>`COUNT(*) FILTER (WHERE ${invoices.invoiceType} <> 'CREDIT_NOTE')::int`,
          creditNoteCount: sql<number>`COUNT(*) FILTER (WHERE ${invoices.invoiceType} = 'CREDIT_NOTE')::int`,
        })
        .from(invoices)
        .where(
          and(
            eq(invoices.outletId, outletId),
            gte(invoices.createdAt, windowStartUtc),
            ne(invoices.status, 'CANCELLED'),
          ),
        )
        .groupBy(revDayExpr),

      tx
        .select({
          day: payDayExpr,
          grossCollectedMinor: sql<string>`COALESCE(SUM(CASE WHEN ${payments.paymentType} <> 'REFUND' THEN ${payments.amountMinor} ELSE 0 END), 0)::text`,
          refundedMinor: sql<string>`COALESCE(SUM(CASE WHEN ${payments.paymentType} = 'REFUND' THEN ${payments.amountMinor} ELSE 0 END), 0)::text`,
          netCollectedMinor: sql<string>`COALESCE(SUM(CASE WHEN ${payments.paymentType} = 'REFUND' THEN -${payments.amountMinor} ELSE ${payments.amountMinor} END), 0)::text`,
          tipMinor: sql<string>`COALESCE(SUM(CASE WHEN ${payments.paymentType} = 'REFUND' THEN -${payments.tipMinor} ELSE ${payments.tipMinor} END), 0)::text`,
          txCount: count(),
        })
        .from(payments)
        .where(
          and(
            eq(payments.outletId, outletId),
            gte(payments.createdAt, windowStartUtc),
          ),
        )
        .groupBy(payDayExpr),

      tx
        .select({
          cnt: count(),
          dueMinor: sql<string>`COALESCE(SUM(GREATEST(0, ${invoices.grandTotalMinor} - ${invoices.paidMinor})), 0)::text`,
        })
        .from(invoices)
        .where(
          and(
            eq(invoices.outletId, outletId),
            sql`${invoices.invoiceType} <> 'CREDIT_NOTE'`,
            sql`${invoices.status} IN ('UNPAID', 'PARTIAL')`,
          ),
        ),

      tx
        .select({
          cnt: count(),
          oldestAt: sql<string | null>`MIN(${cashShifts.openedAt})::text`,
        })
        .from(cashShifts)
        .where(
          and(
            eq(cashShifts.outletId, outletId),
            eq(cashShifts.status, 'OPEN'),
          ),
        ),

      tx
        .select({
          cnt: count(),
          netVarianceMinor: sql<string>`COALESCE(SUM(${dayEndReports.varianceMinor}), 0)::text`,
        })
        .from(dayEndReports)
        .where(
          and(
            eq(dayEndReports.outletId, outletId),
            gte(dayEndReports.businessDate, thirtyDaysAgoYmd),
            ne(dayEndReports.varianceMinor, 0),
          ),
        ),

      tx
        .select({
          cnt: count(),
          totalMinor: sql<string>`COALESCE(SUM(${invoices.grandTotalMinor}), 0)::text`,
        })
        .from(invoices)
        .where(
          and(
            eq(invoices.outletId, outletId),
            eq(invoices.invoiceType, 'CREDIT_NOTE'),
            ne(invoices.status, 'CANCELLED'),
            gte(invoices.createdAt, thirtyDaysAgoUtc),
          ),
        ),

      tx
        .select({
          id: dayEndReports.id,
          businessDate: dayEndReports.businessDate,
          billCount: dayEndReports.billCount,
          grandTotalSumMinor: dayEndReports.grandTotalSumMinor,
          varianceMinor: dayEndReports.varianceMinor,
          closedByName: dayEndReports.closedByName,
        })
        .from(dayEndReports)
        .where(eq(dayEndReports.outletId, outletId))
        .orderBy(desc(dayEndReports.businessDate))
        .limit(4),

      tx
        .select({
          id: invoices.id,
          invoiceNumber: invoices.invoiceNumber,
          invoiceType: invoices.invoiceType,
          status: invoices.status,
          grandTotalMinor: invoices.grandTotalMinor,
          createdAt: invoices.createdAt,
        })
        .from(invoices)
        .where(and(eq(invoices.outletId, outletId), ne(invoices.status, 'CANCELLED')))
        .orderBy(desc(invoices.createdAt))
        .limit(5),
    ]);

    const dailyRevenue: DailyRevenueRow[] = revRows.map((r) => {
      const netRevenueMinor = Number(r.netRevenueMinor ?? 0);
      const taxMinor = Number(r.taxMinor ?? 0);
      return {
        day: r.day,
        grossSalesMinor: Number(r.grossSalesMinor ?? 0),
        refundMinor: Number(r.refundMinor ?? 0),
        netRevenueMinor,
        taxMinor,
        discountMinor: Number(r.discountMinor ?? 0),
        taxableMinor: Math.max(0, netRevenueMinor - taxMinor),
        billCount: Number(r.billCount ?? 0),
        creditNoteCount: Number(r.creditNoteCount ?? 0),
      };
    });

    const dailyPayments: DailyPaymentRow[] = payRows.map((r) => ({
      day: r.day,
      grossCollectedMinor: Number(r.grossCollectedMinor ?? 0),
      refundedMinor: Number(r.refundedMinor ?? 0),
      netCollectedMinor: Number(r.netCollectedMinor ?? 0),
      tipMinor: Number(r.tipMinor ?? 0),
      txCount: Number(r.txCount ?? 0),
    }));

    const unpaidRow = unpaidRowArr[0];
    const openShiftRow = openShiftRowArr[0];
    const varianceRow = varianceRowArr[0];
    const cnRow = creditNote30dArr[0];

    return {
      generatedAtIso: now.toISOString(),
      dailyRevenue,
      dailyPayments,
      alerts: {
        unpaidInvoiceCount: Number(unpaidRow?.cnt ?? 0),
        unpaidDueMinor: Number(unpaidRow?.dueMinor ?? 0),
        openShiftCount: Number(openShiftRow?.cnt ?? 0),
        openShiftOldestAt: openShiftRow?.oldestAt ?? null,
        varianceReportCount: Number(varianceRow?.cnt ?? 0),
        netVarianceMinor: Number(varianceRow?.netVarianceMinor ?? 0),
        creditNoteCount30d: Number(cnRow?.cnt ?? 0),
        creditNoteTotalMinor30d: Number(cnRow?.totalMinor ?? 0),
      },
      recentClosures: recentClosuresRows.map((z) => ({
        id: z.id,
        businessDate: String(z.businessDate),
        billCount: Number(z.billCount ?? 0),
        grandTotalSumMinor: Number(z.grandTotalSumMinor ?? 0),
        varianceMinor: Number(z.varianceMinor ?? 0),
        closedByName: z.closedByName || '',
      })),
      recentInvoices: recentInvoicesRows.map((inv) => ({
        id: inv.id,
        invoiceNumber: inv.invoiceNumber,
        invoiceType: inv.invoiceType,
        status: inv.status,
        grandTotalMinor: Number(inv.grandTotalMinor ?? 0),
        createdAt: inv.createdAt.toISOString(),
      })),
    };
  });
}

export async function loadReportsHubData(
  tenantId: string,
  outletId: string,
  now: Date = new Date(),
): Promise<ReportsHubPayload> {
  const currentYm = toIstMonthKey(now);
  // Load 13 months so the earliest month in 12M still has a prior-month baseline for Change calculation
  const startMonthUtc = startOfIstMonthUtc(addCalendarMonths(currentYm, -12));
  const startZDate = `${addCalendarMonths(currentYm, -11)}-01`;
  const ninetyDaysAgoUtc = startOfIstDayUtc(addCalendarDays(toIstDateKey(now), -89));

  return withTenantTx(tenantId, async (tx) => {
    const revMonthExpr = sql<string>`to_char(${invoices.createdAt} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM')`;
    const channelExpr = sql<string>`COALESCE(${orders.orderChannelCode}, 'OTHER')`;
    const payMonthExpr = sql<string>`to_char(${payments.createdAt} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM')`;
    const dowExpr = sql<number>`EXTRACT(DOW FROM (${invoices.createdAt} AT TIME ZONE 'Asia/Kolkata'))::int`;
    const hourExpr = sql<number>`EXTRACT(HOUR FROM (${invoices.createdAt} AT TIME ZONE 'Asia/Kolkata'))::int`;
    const itemLineExpr = sql<string>`COALESCE(SUM(ROUND(${orderItems.unitPriceMinor} * ${orderItems.quantityThousandths} / 1000.0)), 0)::text`;
    const itemQtyExpr = sql<string>`COALESCE(SUM(${orderItems.quantityThousandths}), 0)::text`;
    const itemCatExpr = sql<string>`COALESCE(NULLIF(btrim(${orderItems.categoryName}), ''), 'Uncategorized')`;

    const [channelRows, tenderRows, zRows, peakHourRows, topDishRows, categoryRevRows] =
      await Promise.all([
      tx
        .select({
          month: revMonthExpr,
          channelCode: channelExpr,
          netRevenueMinor: sql<string>`COALESCE(SUM(CASE WHEN ${invoices.invoiceType} = 'CREDIT_NOTE' THEN -${invoices.grandTotalMinor} ELSE ${invoices.grandTotalMinor} END), 0)::text`,
          taxMinor: sql<string>`COALESCE(SUM(CASE WHEN ${invoices.invoiceType} = 'CREDIT_NOTE' THEN -${invoices.taxMinor} ELSE ${invoices.taxMinor} END), 0)::text`,
          discountMinor: sql<string>`COALESCE(SUM(CASE WHEN ${invoices.invoiceType} = 'CREDIT_NOTE' THEN -${invoices.discountMinor} ELSE ${invoices.discountMinor} END), 0)::text`,
          refundMinor: sql<string>`COALESCE(SUM(CASE WHEN ${invoices.invoiceType} = 'CREDIT_NOTE' THEN ${invoices.grandTotalMinor} ELSE 0 END), 0)::text`,
          billCount: sql<number>`COUNT(*) FILTER (WHERE ${invoices.invoiceType} <> 'CREDIT_NOTE')::int`,
        })
        .from(invoices)
        .leftJoin(orders, eq(invoices.orderId, orders.id))
        .where(
          and(
            eq(invoices.outletId, outletId),
            gte(invoices.createdAt, startMonthUtc),
            ne(invoices.status, 'CANCELLED'),
          ),
        )
        .groupBy(revMonthExpr, channelExpr),

      tx
        .select({
          month: payMonthExpr,
          tenderType: payments.tenderType,
          collectedMinor: sql<string>`COALESCE(SUM(CASE WHEN ${payments.paymentType} <> 'REFUND' THEN ${payments.amountMinor} ELSE 0 END), 0)::text`,
          refundedMinor: sql<string>`COALESCE(SUM(CASE WHEN ${payments.paymentType} = 'REFUND' THEN ${payments.amountMinor} ELSE 0 END), 0)::text`,
          tipMinor: sql<string>`COALESCE(SUM(CASE WHEN ${payments.paymentType} = 'REFUND' THEN -${payments.tipMinor} ELSE ${payments.tipMinor} END), 0)::text`,
          txCount: count(),
        })
        .from(payments)
        .where(
          and(
            eq(payments.outletId, outletId),
            gte(payments.createdAt, startMonthUtc),
          ),
        )
        .groupBy(payMonthExpr, payments.tenderType),

      tx
        .select({
          id: dayEndReports.id,
          businessDate: dayEndReports.businessDate,
          billCount: dayEndReports.billCount,
          grandTotalSumMinor: dayEndReports.grandTotalSumMinor,
          taxTotalMinor: dayEndReports.taxTotalMinor,
          discountTotalMinor: dayEndReports.discountTotalMinor,
          expectedCashMinor: dayEndReports.expectedCashMinor,
          countedCashMinor: dayEndReports.countedCashMinor,
          varianceMinor: dayEndReports.varianceMinor,
          closedByName: dayEndReports.closedByName,
        })
        .from(dayEndReports)
        .where(
          and(
            eq(dayEndReports.outletId, outletId),
            gte(dayEndReports.businessDate, startZDate),
          ),
        )
        .orderBy(desc(dayEndReports.businessDate))
        .limit(366),

      tx
        .select({
          weekday: dowExpr,
          hour: hourExpr,
          revenueMinor: sql<string>`COALESCE(SUM(CASE WHEN ${invoices.invoiceType} = 'CREDIT_NOTE' THEN -${invoices.grandTotalMinor} ELSE ${invoices.grandTotalMinor} END), 0)::text`,
          billCount: sql<number>`COUNT(*) FILTER (WHERE ${invoices.invoiceType} <> 'CREDIT_NOTE')::int`,
        })
        .from(invoices)
        .where(
          and(
            eq(invoices.outletId, outletId),
            gte(invoices.createdAt, ninetyDaysAgoUtc),
            ne(invoices.status, 'CANCELLED'),
          ),
        )
        .groupBy(dowExpr, hourExpr),

      tx
        .select({
          itemName: orderItems.itemName,
          categoryName: itemCatExpr,
          revenueMinor: itemLineExpr,
          qtyThousandths: itemQtyExpr,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(
          and(
            eq(orderItems.outletId, outletId),
            gte(orderItems.createdAt, startMonthUtc),
            ne(orderItems.kitchenStatus, 'VOIDED'),
            eq(orderItems.isComplimentary, false),
            ne(orders.status, 'CANCELLED'),
          ),
        )
        .groupBy(orderItems.itemName, itemCatExpr)
        .orderBy(desc(sql`SUM(ROUND(${orderItems.unitPriceMinor} * ${orderItems.quantityThousandths} / 1000.0))`))
        .limit(12),

      tx
        .select({
          categoryName: itemCatExpr,
          revenueMinor: itemLineExpr,
          qtyThousandths: itemQtyExpr,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(
          and(
            eq(orderItems.outletId, outletId),
            gte(orderItems.createdAt, startMonthUtc),
            ne(orderItems.kitchenStatus, 'VOIDED'),
            eq(orderItems.isComplimentary, false),
            ne(orders.status, 'CANCELLED'),
          ),
        )
        .groupBy(itemCatExpr)
        .orderBy(desc(sql`SUM(ROUND(${orderItems.unitPriceMinor} * ${orderItems.quantityThousandths} / 1000.0))`))
        .limit(24),
    ]);

    return {
      generatedAtIso: now.toISOString(),
      monthlyChannels: channelRows.map((r) => ({
        month: r.month,
        channelCode: r.channelCode,
        netRevenueMinor: Number(r.netRevenueMinor ?? 0),
        taxMinor: Number(r.taxMinor ?? 0),
        discountMinor: Number(r.discountMinor ?? 0),
        refundMinor: Number(r.refundMinor ?? 0),
        billCount: Number(r.billCount ?? 0),
      })),
      monthlyTenders: tenderRows.map((r) => ({
        month: r.month,
        tenderType: r.tenderType,
        collectedMinor: Number(r.collectedMinor ?? 0),
        refundedMinor: Number(r.refundedMinor ?? 0),
        tipMinor: Number(r.tipMinor ?? 0),
        txCount: Number(r.txCount ?? 0),
      })),
      zReports: zRows.map((z) => ({
        id: z.id,
        businessDate: String(z.businessDate),
        billCount: Number(z.billCount ?? 0),
        grandTotalSumMinor: Number(z.grandTotalSumMinor ?? 0),
        taxTotalMinor: Number(z.taxTotalMinor ?? 0),
        discountTotalMinor: Number(z.discountTotalMinor ?? 0),
        expectedCashMinor: Number(z.expectedCashMinor ?? 0),
        countedCashMinor: Number(z.countedCashMinor ?? 0),
        varianceMinor: Number(z.varianceMinor ?? 0),
        closedByName: z.closedByName || '',
      })),
      peakHours: peakHourRows.map((p) => ({
        weekday: Number(p.weekday ?? 0),
        hour: Number(p.hour ?? 0),
        revenueMinor: Number(p.revenueMinor ?? 0),
        billCount: Number(p.billCount ?? 0),
      })),
      topDishes: topDishRows.map((d) => ({
        itemName: d.itemName,
        categoryName: d.categoryName,
        revenueMinor: Number(d.revenueMinor ?? 0),
        qtyThousandths: Number(d.qtyThousandths ?? 0),
      })),
      categoryRevenue: categoryRevRows.map((c) => ({
        categoryName: c.categoryName,
        revenueMinor: Number(c.revenueMinor ?? 0),
        qtyThousandths: Number(c.qtyThousandths ?? 0),
      })),
    };
  });
}

export async function loadGstInvoicesForRange(
  tenantId: string,
  outletId: string,
  fromYmd: string,
  toYmd: string,
): Promise<{ rows: GstInvoiceInput[]; isTruncated: boolean }> {
  const fromUtc = new Date(`${fromYmd}T00:00:00+05:30`);
  const toUtc = new Date(`${toYmd}T23:59:59.999+05:30`);

  const rows = await withTenantTx(tenantId, (tx) =>
    tx
      .select({
        id: invoices.id,
        invoiceNumber: invoices.invoiceNumber,
        invoiceType: invoices.invoiceType,
        status: invoices.status,
        supplyType: invoices.supplyType,
        buyerGstin: invoices.buyerGstin,
        subtotalMinor: invoices.subtotalMinor,
        discountMinor: invoices.discountMinor,
        chargesMinor: invoices.chargesMinor,
        taxMinor: invoices.taxMinor,
        roundOffMinor: invoices.roundOffMinor,
        grandTotalMinor: invoices.grandTotalMinor,
        originalInvoiceId: invoices.originalInvoiceId,
        taxBreakdown: invoices.taxBreakdown,
        lineItems: invoices.lineItems,
        createdAt: invoices.createdAt,
      })
      .from(invoices)
      .where(
        and(
          eq(invoices.outletId, outletId),
          gte(invoices.createdAt, fromUtc),
          lte(invoices.createdAt, toUtc),
        ),
      )
      .orderBy(desc(invoices.createdAt))
      .limit(5000),
  );

  return {
    rows: rows.map((r) => ({
      ...r,
      createdAt: r.createdAt.toISOString(),
      taxBreakdown: Array.isArray(r.taxBreakdown)
        ? (r.taxBreakdown as GstInvoiceInput['taxBreakdown'])
        : [],
      lineItems: Array.isArray(r.lineItems)
        ? (r.lineItems as GstInvoiceInput['lineItems'])
        : [],
    })),
    isTruncated: rows.length >= 5000,
  };
}
