import { and, asc, desc, eq, ne, sql } from 'drizzle-orm';
import {
  goodsReceiptNotes,
  inventoryItems,
  outlets,
  supplierItemPrices,
  supplierPayments,
  suppliers,
} from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { PageHeader } from '@/components/shell/page-header';
import { SuppliersClient } from './suppliers-client';

export const metadata = { title: 'Suppliers & Third Parties' };

export default async function SuppliersPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.procurement.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const parties = await tx
      .select()
      .from(suppliers)
      .where(and(eq(suppliers.tenantId, ctx.tenantId), eq(suppliers.isActive, true)))
      .orderBy(asc(suppliers.name));
    const outletRows = await tx
      .select({ id: outlets.id, tradeName: outlets.tradeName })
      .from(outlets)
      .where(and(eq(outlets.tenantId, ctx.tenantId), eq(outlets.isActive, true)));
    const dueRows = await tx
      .select({
        supplierId: goodsReceiptNotes.supplierId,
        dueMinor: sql<string>`COALESCE(SUM(GREATEST(0, ${goodsReceiptNotes.totalMinor} - ${goodsReceiptNotes.paidMinor})), 0)::text`,
      })
      .from(goodsReceiptNotes)
      .where(and(eq(goodsReceiptNotes.outletId, outlet.outletId), ne(goodsReceiptNotes.paymentStatus, 'PAID')))
      .groupBy(goodsReceiptNotes.supplierId);
    const unpaidGrns = await tx
      .select({
        id: goodsReceiptNotes.id,
        grnNumber: goodsReceiptNotes.grnNumber,
        supplierId: goodsReceiptNotes.supplierId,
        totalMinor: goodsReceiptNotes.totalMinor,
        paidMinor: goodsReceiptNotes.paidMinor,
      })
      .from(goodsReceiptNotes)
      .where(and(eq(goodsReceiptNotes.outletId, outlet.outletId), ne(goodsReceiptNotes.paymentStatus, 'PAID')))
      .orderBy(desc(goodsReceiptNotes.receivedAt));
    const payments = await tx
      .select()
      .from(supplierPayments)
      .where(eq(supplierPayments.outletId, outlet.outletId))
      .orderBy(desc(supplierPayments.paidAt))
      .limit(100);
    const prices = await tx
      .select()
      .from(supplierItemPrices)
      .where(eq(supplierItemPrices.outletId, outlet.outletId))
      .orderBy(desc(supplierItemPrices.recordedAt))
      .limit(150);
    const items = await tx
      .select({ id: inventoryItems.id, name: inventoryItems.name })
      .from(inventoryItems)
      .where(eq(inventoryItems.outletId, outlet.outletId));
    return { parties, outlets: outletRows, dueRows, unpaidGrns, payments, prices, items };
  });

  const dueBySupplier = new Map(
    data.dueRows.filter((d) => d.supplierId).map((d) => [d.supplierId!, Number(d.dueMinor)]),
  );
  const partyMap = new Map(data.parties.map((p) => [p.id, p.name]));
  const itemMap = new Map(data.items.map((i) => [i.id, i.name]));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Suppliers & Third Parties"
        description="Manage vendors, buyers, franchises, central kitchen links, price history matrix, and AP payments."
      />
      <SuppliersClient
        outletId={outlet.outletId}
        outlets={data.outlets}
        parties={data.parties.map((p) => {
          const bank = (p.bankDetails && typeof p.bankDetails === 'object' ? p.bankDetails : {}) as Record<string, string>;
          return {
            id: p.id,
            name: p.name,
            thirdPartyType: p.thirdPartyType as 'SUPPLIER' | 'BUYER' | 'CENTRAL_KITCHEN' | 'FRANCHISE' | 'OTHER',
            contactPerson: p.contactPerson,
            phone: p.phone,
            email: p.email ?? '',
            gstin: p.gstin ?? '',
            panNumber: p.panNumber ?? '',
            address: p.address,
            paymentTermsDays: Number(p.paymentTermsDays),
            leadTimeDays: Number(p.leadTimeDays),
            creditLimitMinor: Number(p.creditLimitMinor),
            linkedOutletId: p.linkedOutletId,
            bankAccount: bank.account ?? '',
            ifsc: bank.ifsc ?? '',
            upiId: bank.upiId ?? '',
            notes: p.notes,
            dueMinor: dueBySupplier.get(p.id) ?? 0,
          };
        })}
        unpaidGrns={data.unpaidGrns.filter((g) => g.supplierId).map((g) => ({
          id: g.id,
          grnNumber: g.grnNumber,
          supplierId: g.supplierId!,
          dueMinor: Math.max(0, Number(g.totalMinor) - Number(g.paidMinor)),
        }))}
        payments={data.payments.map((pay) => ({
          id: pay.id,
          supplierName: partyMap.get(pay.supplierId) ?? 'Party',
          amountMinor: Number(pay.amountMinor),
          paymentMode: pay.paymentMode,
          referenceNo: pay.reference,
          paidAt: pay.paidAt.toISOString(),
        }))}
        prices={data.prices.map((pr) => ({
          id: pr.id,
          supplierName: partyMap.get(pr.supplierId) ?? 'Supplier',
          itemName: itemMap.get(pr.inventoryItemId) ?? 'Item',
          unitCode: pr.unitCode,
          unitCostMinor: Number(pr.unitCostMinor),
          recordedAt: pr.recordedAt.toISOString(),
        }))}
      />
    </div>
  );
}
