import { and, count, eq, inArray, lte, sql } from 'drizzle-orm';
import {
  inventoryItems,
  invoices,
  kitchenOrderTickets,
  licensePlans,
  orders,
  outletLicenses,
} from '@/db/schema';
import { withTenantTx } from '@/db/rls';
import { licenseStatusLabel } from '@/lib/format';

export interface ShellCounts {
  unpaidInvoices: number;
  openOrders: number;
  activeKots: number;
  lowStock: number;
}

export interface ShellContextData {
  planLabel: string;
  counts: ShellCounts;
}

export async function loadShellContext(
  tenantId: string,
  outletId: string,
  inventoryTracked: boolean,
): Promise<ShellContextData> {
  return withTenantTx(tenantId, async (tx) => {
    const [licenseRows, unpaidRows, openOrderRows, activeKotRows, lowStockRows] =
      await Promise.all([
        tx
          .select({
            status: outletLicenses.status,
            planName: licensePlans.name,
          })
          .from(outletLicenses)
          .leftJoin(licensePlans, eq(outletLicenses.planId, licensePlans.id))
          .where(eq(outletLicenses.outletId, outletId))
          .limit(1),

        tx
          .select({ total: count() })
          .from(invoices)
          .where(
            and(
              eq(invoices.outletId, outletId),
              sql`${invoices.invoiceType} <> 'CREDIT_NOTE'`,
              sql`${invoices.status} IN ('UNPAID', 'PARTIAL')`,
            ),
          ),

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

        inventoryTracked
          ? tx
              .select({ total: count() })
              .from(inventoryItems)
              .where(
                and(
                  eq(inventoryItems.outletId, outletId),
                  eq(inventoryItems.isActive, true),
                  sql`${inventoryItems.reorderLevelTh} > 0`,
                  lte(inventoryItems.currentStockTh, inventoryItems.reorderLevelTh),
                ),
              )
          : Promise.resolve([{ total: 0 }]),
      ]);

    const lic = licenseRows[0];
    const planLabel = lic?.planName
      ? lic.planName
      : lic?.status
        ? licenseStatusLabel(lic.status)
        : 'Standard plan';

    return {
      planLabel,
      counts: {
        unpaidInvoices: Number(unpaidRows[0]?.total ?? 0),
        openOrders: Number(openOrderRows[0]?.total ?? 0),
        activeKots: Number(activeKotRows[0]?.total ?? 0),
        lowStock: Number(lowStockRows[0]?.total ?? 0),
      },
    };
  });
}
