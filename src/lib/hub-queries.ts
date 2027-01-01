import { and, count, desc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import {
  addonGroups,
  customers,
  inventoryItems,
  invoices,
  kitchenOrderTickets,
  menuCategories,
  menuItems,
  orders,
  purchaseOrders,
  wastageLogs,
} from '@/db/schema';
import { withTenantTx } from '@/db/rls';
import { computeCostMinorFromBase } from '@/lib/inventory-settings';
import {
  addCalendarDays,
  startOfIstDayUtc,
  toIstDateKey,
} from '@/lib/analytics-helpers';

export interface OperationsHubData {
  openOrdersCount: number;
  activeKotsCount: number;
  todayBillsCount: number;
  unpaidInvoicesCount: number;
  unpaidDueMinor: number;
  channelMix: Array<{ channel: string; orders: number }>;
  hourlyOrders: Array<{ hour: number; label: string; orders: number }>;
}

export interface MenuHubData {
  totalDishes: number;
  activeCategories: number;
  addonGroupsCount: number;
  outOfStockCount: number;
  categories: Array<{ category: string; dishes: number }>;
  dietaryMix: Array<{ dietary: string; count: number }>;
}

export interface InventoryHubData {
  inventoryTracked: boolean;
  activeItemsCount: number;
  lowStockCount: number;
  openPosCount: number;
  wastage30dMinor: number;
  stockByCategory: Array<{ category: string; valueMinor: number }>;
  dailyWastage: Array<{ day: string; costMinor: number }>;
}

export interface CrmHubData {
  totalGuests: number;
  creditEnabledCount: number;
  blockedCount: number;
  totalReceivableMinor: number;
  totalCreditLimitMinor: number;
  topDebtors: Array<{ name: string; phone: string; balanceMinor: number; limitMinor: number }>;
}

export async function loadOperationsHubData(
  tenantId: string,
  outletId: string,
  now: Date = new Date(),
): Promise<OperationsHubData> {
  const todayStart = startOfIstDayUtc(toIstDateKey(now));
  const sevenDaysAgo = startOfIstDayUtc(addCalendarDays(toIstDateKey(now), -6));

  return withTenantTx(tenantId, async (tx) => {
    const hourExpr = sql<number>`EXTRACT(HOUR FROM (${orders.createdAt} AT TIME ZONE 'Asia/Kolkata'))::int`;

    const [openRow, kotRow, billsRow, unpaidRow, channelRows, hourlyRows] = await Promise.all([
      tx
        .select({ total: count() })
        .from(orders)
        .where(
          and(
            eq(orders.outletId, outletId),
            inArray(orders.status, ['OPEN', 'HOLD', 'BILLED']),
          ),
        ),
      tx
        .select({ total: count() })
        .from(kitchenOrderTickets)
        .where(
          and(
            eq(kitchenOrderTickets.outletId, outletId),
            inArray(kitchenOrderTickets.kitchenStatus, ['PENDING', 'PREPARING', 'READY']),
          ),
        ),
      tx
        .select({ total: count() })
        .from(invoices)
        .where(
          and(
            eq(invoices.outletId, outletId),
            gte(invoices.createdAt, todayStart),
            ne(invoices.status, 'CANCELLED'),
            sql`${invoices.invoiceType} <> 'CREDIT_NOTE'`,
          ),
        ),
      tx
        .select({
          total: count(),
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
          channel: orders.orderChannelCode,
          orders: count(),
        })
        .from(orders)
        .where(
          and(
            eq(orders.outletId, outletId),
            gte(orders.createdAt, sevenDaysAgo),
            ne(orders.status, 'CANCELLED'),
          ),
        )
        .groupBy(orders.orderChannelCode),
      tx
        .select({
          hour: hourExpr,
          orders: count(),
        })
        .from(orders)
        .where(
          and(
            eq(orders.outletId, outletId),
            gte(orders.createdAt, todayStart),
            ne(orders.status, 'CANCELLED'),
          ),
        )
        .groupBy(hourExpr),
    ]);

    const hourMap = new Map<number, number>();
    for (const r of hourlyRows) hourMap.set(Number(r.hour), Number(r.orders));
    const hourlyOrders = Array.from({ length: 15 }, (_, i) => {
      const hour = 9 + i;
      const label = hour === 12 ? '12 PM' : hour < 12 ? `${hour} AM` : `${hour - 12} PM`;
      return { hour, label, orders: hourMap.get(hour) ?? 0 };
    });

    return {
      openOrdersCount: Number(openRow[0]?.total ?? 0),
      activeKotsCount: Number(kotRow[0]?.total ?? 0),
      todayBillsCount: Number(billsRow[0]?.total ?? 0),
      unpaidInvoicesCount: Number(unpaidRow[0]?.total ?? 0),
      unpaidDueMinor: Number(unpaidRow[0]?.dueMinor ?? 0),
      channelMix: channelRows.map((c) => ({
        channel: c.channel,
        orders: Number(c.orders ?? 0),
      })),
      hourlyOrders,
    };
  });
}

export async function loadMenuHubData(
  tenantId: string,
  outletId: string,
): Promise<MenuHubData> {
  return withTenantTx(tenantId, async (tx) => {
    const [itemsRows, catCountRows, addonRows, byCatRows, byDietRows] = await Promise.all([
      tx
        .select({
          total: count(),
          outOfStock: sql<number>`COUNT(*) FILTER (WHERE ${menuItems.isAvailable} = false)::int`,
        })
        .from(menuItems)
        .where(eq(menuItems.outletId, outletId)),
      tx
        .select({ total: count() })
        .from(menuCategories)
        .where(and(eq(menuCategories.outletId, outletId), eq(menuCategories.isActive, true))),
      tx
        .select({ total: count() })
        .from(addonGroups)
        .where(eq(addonGroups.outletId, outletId)),
      tx
        .select({
          category: menuCategories.name,
          dishes: count(),
        })
        .from(menuItems)
        .innerJoin(menuCategories, eq(menuItems.categoryId, menuCategories.id))
        .where(eq(menuItems.outletId, outletId))
        .groupBy(menuCategories.name)
        .orderBy(desc(count()))
        .limit(12),
      tx
        .select({
          dietary: menuItems.dietaryType,
          cnt: count(),
        })
        .from(menuItems)
        .where(eq(menuItems.outletId, outletId))
        .groupBy(menuItems.dietaryType),
    ]);

    return {
      totalDishes: Number(itemsRows[0]?.total ?? 0),
      activeCategories: Number(catCountRows[0]?.total ?? 0),
      addonGroupsCount: Number(addonRows[0]?.total ?? 0),
      outOfStockCount: Number(itemsRows[0]?.outOfStock ?? 0),
      categories: byCatRows.map((c) => ({
        category: c.category,
        dishes: Number(c.dishes ?? 0),
      })),
      dietaryMix: byDietRows.map((d) => ({
        dietary: d.dietary,
        count: Number(d.cnt ?? 0),
      })),
    };
  });
}

export async function loadInventoryHubData(
  tenantId: string,
  outletId: string,
  inventoryTracked: boolean,
  now: Date = new Date(),
): Promise<InventoryHubData> {
  const todayYmd = toIstDateKey(now);
  const thirtyDaysAgoUtc = startOfIstDayUtc(addCalendarDays(todayYmd, -29));
  const fourteenDaysAgoUtc = startOfIstDayUtc(addCalendarDays(todayYmd, -13));

  return withTenantTx(tenantId, async (tx) => {
    const dayExpr = sql<string>`to_char(${wastageLogs.createdAt} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')`;

    const [activeItems, lowStockRows, openPoRows, wastage30dRows, wasteDailyRows] =
      await Promise.all([
        tx
          .select({
            category: inventoryItems.category,
            currentStockTh: inventoryItems.currentStockTh,
            avgUnitCostMp: inventoryItems.avgUnitCostMp,
          })
          .from(inventoryItems)
          .where(and(eq(inventoryItems.outletId, outletId), eq(inventoryItems.isActive, true))),
        tx
          .select({ total: count() })
          .from(inventoryItems)
          .where(
            and(
              eq(inventoryItems.outletId, outletId),
              eq(inventoryItems.isActive, true),
              sql`${inventoryItems.reorderLevelTh} > 0`,
              lte(inventoryItems.currentStockTh, inventoryItems.reorderLevelTh),
            ),
          ),
        tx
          .select({ total: count() })
          .from(purchaseOrders)
          .where(
            and(
              eq(purchaseOrders.outletId, outletId),
              inArray(purchaseOrders.status, ['DRAFT', 'APPROVED', 'SENT', 'PARTIAL']),
            ),
          ),
        tx
          .select({
            totalMinor: sql<string>`COALESCE(SUM(${wastageLogs.costMinor}), 0)::text`,
          })
          .from(wastageLogs)
          .where(
            and(
              eq(wastageLogs.outletId, outletId),
              gte(wastageLogs.createdAt, thirtyDaysAgoUtc),
            ),
          ),
        tx
          .select({
            day: dayExpr,
            costMinor: sql<string>`COALESCE(SUM(${wastageLogs.costMinor}), 0)::text`,
          })
          .from(wastageLogs)
          .where(
            and(
              eq(wastageLogs.outletId, outletId),
              gte(wastageLogs.createdAt, fourteenDaysAgoUtc),
            ),
          )
          .groupBy(dayExpr),
      ]);

    const catMap = new Map<string, number>();
    for (const item of activeItems) {
      const valueMinor = computeCostMinorFromBase(
        Math.max(0, Number(item.currentStockTh ?? 0)),
        Math.max(0, Number(item.avgUnitCostMp ?? 0)),
      );
      const cat = item.category || 'General';
      catMap.set(cat, (catMap.get(cat) ?? 0) + valueMinor);
    }

    const stockByCategory = [...catMap.entries()]
      .map(([category, valueMinor]) => ({ category, valueMinor }))
      .filter((c) => c.valueMinor > 0)
      .sort((a, b) => b.valueMinor - a.valueMinor)
      .slice(0, 8);

    const wasteMap = new Map<string, number>();
    for (const w of wasteDailyRows) wasteMap.set(w.day, Number(w.costMinor ?? 0));

    const dailyWastage = Array.from({ length: 14 }, (_, idx) => {
      const day = addCalendarDays(todayYmd, -(13 - idx));
      return { day, costMinor: wasteMap.get(day) ?? 0 };
    });

    return {
      inventoryTracked,
      activeItemsCount: activeItems.length,
      lowStockCount: Number(lowStockRows[0]?.total ?? 0),
      openPosCount: Number(openPoRows[0]?.total ?? 0),
      wastage30dMinor: Number(wastage30dRows[0]?.totalMinor ?? 0),
      stockByCategory,
      dailyWastage,
    };
  });
}

export async function loadCrmHubData(
  tenantId: string,
  outletId: string,
): Promise<CrmHubData> {
  return withTenantTx(tenantId, async (tx) => {
    const [summaryRows, debtors] = await Promise.all([
      tx
        .select({
          total: count(),
          creditEnabled: sql<number>`COUNT(*) FILTER (WHERE ${customers.isCreditAllowed} = true)::int`,
          blocked: sql<number>`COUNT(*) FILTER (WHERE ${customers.isBlocked} = true)::int`,
          totalReceivableMinor: sql<string>`COALESCE(SUM(GREATEST(0, ${customers.creditBalanceMinor})), 0)::text`,
          totalCreditLimitMinor: sql<string>`COALESCE(SUM(CASE WHEN ${customers.isCreditAllowed} = true THEN GREATEST(0, ${customers.creditLimitMinor}) ELSE 0 END), 0)::text`,
        })
        .from(customers)
        .where(eq(customers.outletId, outletId)),
      tx
        .select({
          displayName: customers.displayName,
          phone: customers.phone,
          creditBalanceMinor: customers.creditBalanceMinor,
          creditLimitMinor: customers.creditLimitMinor,
        })
        .from(customers)
        .where(
          and(
            eq(customers.outletId, outletId),
            sql`${customers.creditBalanceMinor} > 0`,
          ),
        )
        .orderBy(desc(customers.creditBalanceMinor))
        .limit(8),
    ]);

    const s = summaryRows[0];
    return {
      totalGuests: Number(s?.total ?? 0),
      creditEnabledCount: Number(s?.creditEnabled ?? 0),
      blockedCount: Number(s?.blocked ?? 0),
      totalReceivableMinor: Number(s?.totalReceivableMinor ?? 0),
      totalCreditLimitMinor: Number(s?.totalCreditLimitMinor ?? 0),
      topDebtors: debtors.map((d) => ({
        name: d.displayName,
        phone: d.phone,
        balanceMinor: Number(d.creditBalanceMinor ?? 0),
        limitMinor: Number(d.creditLimitMinor ?? 0),
      })),
    };
  });
}
