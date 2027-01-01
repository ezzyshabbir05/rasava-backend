'use server';

import { revalidatePath } from 'next/cache';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  goodsReceiptNotes,
  grnItems,
  inventoryIndentItems,
  inventoryIndents,
  inventoryItems,
  outlets,
  purchaseOrderItems,
  purchaseOrders,
  purchaseReturnItems,
  purchaseReturns,
  supplierItemPrices,
  supplierPayments,
  suppliers,
} from '@/db/schema';
import { bumpCursorAndNotify, withTenantTx } from '@/db/rls';
import { requireOutletPermission } from '@/lib/authz';
import {
  assertNotPeriodLockedTx,
  loadFullInventorySettingsTx,
  nextInventoryDocNumberTx,
  postStockMovementTx,
  resolveItemUnitFactorTx,
} from '@/lib/inventory-engine';
import {
  allocateLandedCostMinor,
  computeBaseQtyTh,
  computeBaseUnitCostMp,
  computeGstSplit,
  THIRD_PARTY_TYPES,
  toThousandths,
} from '@/lib/inventory-settings';
import { generateUuidV7 } from '@/lib/station/crypto';
import type { ActionResult } from './auth-actions';

// ---------------------------------------------------------------------------
// 1. Suppliers & Third Parties
// ---------------------------------------------------------------------------

const supplierSchema = z.object({
  outletId: z.string().uuid(),
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(120),
  thirdPartyType: z.enum(THIRD_PARTY_TYPES).default('SUPPLIER'),
  contactPerson: z.string().trim().max(100).default(''),
  phone: z.string().trim().max(32).default(''),
  email: z.string().trim().max(120).optional().nullable(),
  gstin: z.string().trim().toUpperCase().max(15).optional().nullable(),
  panNumber: z.string().trim().toUpperCase().max(10).optional().nullable(),
  address: z.string().trim().max(400).default(''),
  paymentTermsDays: z.number().int().min(0).max(365).default(0),
  leadTimeDays: z.number().int().min(0).max(365).default(0),
  creditLimitRupees: z.number().min(0).default(0),
  linkedOutletId: z.string().uuid().nullable().optional(),
  bankAccount: z.string().trim().max(64).optional(),
  ifsc: z.string().trim().toUpperCase().max(16).optional(),
  upiId: z.string().trim().max(80).optional(),
  notes: z.string().trim().max(500).default(''),
});

export async function upsertSupplierAction(
  input: z.infer<typeof supplierSchema>,
): Promise<ActionResult<{ id: string }>> {
  const parsed = supplierSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid supplier details.' };
  }
  const d = parsed.data;
  const { ctx } = await requireOutletPermission(d.outletId, 'web.procurement.manage');

  const bankDetails =
    d.bankAccount || d.ifsc || d.upiId
      ? { account: d.bankAccount ?? '', ifsc: d.ifsc ?? '', upiId: d.upiId ?? '' }
      : null;

  try {
    const id = await withTenantTx(ctx.tenantId, async (tx) => {
      const sid = d.id ?? generateUuidV7();
      const gstinVal = d.gstin && /^[0-9A-Z]{15}$/.test(d.gstin) ? d.gstin : null;
      if (d.gstin && !gstinVal) throw new Error('GSTIN must be exactly 15 alphanumeric characters.');
      const panVal = d.panNumber && /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(d.panNumber) ? d.panNumber : null;
      if (d.panNumber && !panVal) throw new Error('PAN must match format ABCDE1234F.');

      if (d.id) {
        await tx
          .update(suppliers)
          .set({
            name: d.name,
            thirdPartyType: d.thirdPartyType,
            contactPerson: d.contactPerson,
            phone: d.phone,
            email: d.email || null,
            gstin: gstinVal,
            panNumber: panVal,
            bankDetails,
            address: d.address,
            paymentTermsDays: d.paymentTermsDays,
            leadTimeDays: d.leadTimeDays,
            creditLimitMinor: Math.round(d.creditLimitRupees * 100),
            linkedOutletId: d.linkedOutletId || null,
            notes: d.notes,
            updatedAt: sql`now()`,
          })
          .where(and(eq(suppliers.id, d.id), eq(suppliers.tenantId, ctx.tenantId)));
      } else {
        await tx.insert(suppliers).values({
          id: sid,
          tenantId: ctx.tenantId,
          name: d.name,
          thirdPartyType: d.thirdPartyType,
          contactPerson: d.contactPerson,
          phone: d.phone,
          email: d.email || null,
          gstin: gstinVal,
          panNumber: panVal,
          bankDetails,
          address: d.address,
          paymentTermsDays: d.paymentTermsDays,
          leadTimeDays: d.leadTimeDays,
          creditLimitMinor: Math.round(d.creditLimitRupees * 100),
          linkedOutletId: d.linkedOutletId || null,
          notes: d.notes,
        });
      }
      return sid;
    });

    revalidatePath('/inventory/suppliers');
    revalidatePath('/inventory/purchase-orders');
    revalidatePath('/inventory/purchases');
    revalidatePath('/inventory/sales');
    return { ok: true, message: d.id ? 'Party updated.' : 'Party created.', data: { id } };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to save party.' };
  }
}

export async function recordSupplierPaymentAction(input: {
  outletId: string;
  supplierId: string;
  grnId?: string | null;
  amountRupees: number;
  paymentMode: string;
  referenceNo?: string;
  notes?: string;
}): Promise<ActionResult> {
  if (!Number.isFinite(input.amountRupees) || input.amountRupees <= 0) {
    return { ok: false, error: 'Payment amount must be greater than zero.' };
  }
  const { ctx } = await requireOutletPermission(input.outletId, 'web.procurement.manage');
  const amountMinor = Math.round(input.amountRupees * 100);

  try {
    await withTenantTx(ctx.tenantId, async (tx) => {
      await tx.insert(supplierPayments).values({
        id: generateUuidV7(),
        tenantId: ctx.tenantId,
        outletId: input.outletId,
        supplierId: input.supplierId,
        grnId: input.grnId || null,
        amountMinor,
        paymentMode: input.paymentMode || 'BANK_TRANSFER',
        reference: input.referenceNo ?? '',
        notes: input.notes ?? '',
        paidBy: ctx.fullName,
      });

      if (input.grnId) {
        const [grn] = await tx
          .select({
            supplierId: goodsReceiptNotes.supplierId,
            paidMinor: goodsReceiptNotes.paidMinor,
            totalMinor: goodsReceiptNotes.totalMinor,
          })
          .from(goodsReceiptNotes)
          .where(
            and(
              eq(goodsReceiptNotes.id, input.grnId),
              eq(goodsReceiptNotes.outletId, input.outletId),
            ),
          )
          .for('update')
          .limit(1);
        if (!grn) {
          throw new Error('GRN not found for this outlet.');
        }
        if (grn.supplierId && grn.supplierId !== input.supplierId) {
          throw new Error('Selected GRN belongs to a different supplier.');
        }
        const nextPaid = Number(grn.paidMinor) + amountMinor;
        const total = Number(grn.totalMinor);
        if (nextPaid > total) {
          throw new Error('Payment exceeds the remaining balance on this GRN.');
        }
        const status = nextPaid >= total ? 'PAID' : nextPaid > 0 ? 'PARTIAL' : 'UNPAID';
        await tx
          .update(goodsReceiptNotes)
          .set({ paidMinor: nextPaid, paymentStatus: status })
          .where(eq(goodsReceiptNotes.id, input.grnId));
      }
    });

    revalidatePath('/inventory/suppliers');
    revalidatePath('/inventory/purchases');
    return { ok: true, message: 'Payment recorded.' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to record payment.' };
  }
}

// ---------------------------------------------------------------------------
// 2. Indents (Raise Request for Purchase / Internal Transfer)
// ---------------------------------------------------------------------------

const indentSchema = z.object({
  outletId: z.string().uuid(),
  requestType: z.enum(['PURCHASE', 'INTERNAL_TRANSFER']).default('PURCHASE'),
  targetOutletId: z.string().uuid().nullable().optional(),
  neededByDate: z.string().optional().nullable(),
  notes: z.string().trim().max(400).default(''),
  submitImmediately: z.boolean().default(true),
  items: z.array(
    z.object({
      inventoryItemId: z.string().uuid(),
      unitCode: z.string().trim().min(1).max(16),
      qty: z.number().positive(),
      notes: z.string().trim().max(200).default(''),
    }),
  ).min(1).max(80),
});

export async function createIndentAction(
  input: z.infer<typeof indentSchema>,
): Promise<ActionResult<{ id: string; indentNumber: string }>> {
  const parsed = indentSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid indent.' };
  }
  const d = parsed.data;
  const { ctx } = await requireOutletPermission(d.outletId, 'web.inventory.manage');

  try {
    const res = await withTenantTx(ctx.tenantId, async (tx) => {
      const settings = await loadFullInventorySettingsTx(tx, d.outletId);
      const id = generateUuidV7();
      const num = await nextInventoryDocNumberTx(tx, ctx.tenantId, d.outletId, 'IND');
      const initialStatus = !d.submitImmediately
        ? 'DRAFT'
        : settings.config.requireIndentApproval
          ? 'SUBMITTED'
          : 'APPROVED';

      await tx.insert(inventoryIndents).values({
        id,
        tenantId: ctx.tenantId,
        outletId: d.outletId,
        indentNumber: num,
        requestType: d.requestType,
        targetOutletId: d.targetOutletId || null,
        status: initialStatus,
        neededByDate: d.neededByDate || null,
        notes: d.notes,
        requestedBy: ctx.fullName,
        approvedBy: initialStatus === 'APPROVED' ? ctx.fullName : null,
        approvedAt: initialStatus === 'APPROVED' ? new Date() : null,
      });

      for (const ln of d.items) {
        const { factorToBaseTh } = await resolveItemUnitFactorTx(tx, d.outletId, ln.inventoryItemId, ln.unitCode);
        const inputQtyTh = toThousandths(ln.qty);
        const baseQtyTh = Math.max(1, computeBaseQtyTh(inputQtyTh, factorToBaseTh));
        await tx.insert(inventoryIndentItems).values({
          id: generateUuidV7(),
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          indentId: id,
          inventoryItemId: ln.inventoryItemId,
          unitCode: ln.unitCode,
          inputQtyTh,
          baseQtyTh,
          notes: ln.notes,
        });
      }

      return { id, indentNumber: num };
    });

    revalidatePath('/inventory/indents');
    return { ok: true, message: `Indent ${res.indentNumber} created.`, data: res };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to create indent.' };
  }
}

export async function updateIndentStatusAction(input: {
  outletId: string;
  id: string;
  status: 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
}): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(input.outletId, 'web.inventory.manage');
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(inventoryIndents)
      .set({
        status: input.status,
        ...(input.status === 'APPROVED' ? { approvedBy: ctx.fullName, approvedAt: sql`now()` } : {}),
        updatedAt: sql`now()`,
      })
      .where(and(eq(inventoryIndents.id, input.id), eq(inventoryIndents.outletId, input.outletId)));
  });
  revalidatePath('/inventory/indents');
  return { ok: true, message: `Indent marked ${input.status.toLowerCase()}.` };
}

export async function convertIndentToPoAction(input: {
  outletId: string;
  indentId: string;
  supplierId: string;
}): Promise<ActionResult<{ poNumber: string }>> {
  const { ctx } = await requireOutletPermission(input.outletId, 'web.procurement.manage');
  try {
    const poNumber = await withTenantTx(ctx.tenantId, async (tx) => {
      const [ind] = await tx
        .select()
        .from(inventoryIndents)
        .where(and(eq(inventoryIndents.id, input.indentId), eq(inventoryIndents.outletId, input.outletId)))
        .for('update')
        .limit(1);
      if (!ind || ind.status !== 'APPROVED') {
        throw new Error('Only approved indents can be converted to a Purchase Order.');
      }
      if (ind.requestType !== 'PURCHASE') {
        throw new Error('Only purchase indents can be converted to a vendor Purchase Order.');
      }

      const indItems = await tx
        .select()
        .from(inventoryIndentItems)
        .where(and(eq(inventoryIndentItems.outletId, input.outletId), eq(inventoryIndentItems.indentId, ind.id)));
      if (indItems.length === 0) throw new Error('Indent has no items.');

      const poId = generateUuidV7();
      const num = await nextInventoryDocNumberTx(tx, ctx.tenantId, input.outletId, 'PO');

      let subtotal = 0;
      let tax = 0;
      await tx.insert(purchaseOrders).values({
        id: poId,
        tenantId: ctx.tenantId,
        outletId: input.outletId,
        poNumber: num,
        supplierId: input.supplierId,
        indentId: ind.id,
        status: 'DRAFT',
        expectedDate: ind.neededByDate,
        notes: `From indent ${ind.indentNumber}`,
        createdByName: ctx.fullName,
      });

      for (const ln of indItems) {
        const [item] = await tx
          .select({ gstRateBps: inventoryItems.gstRateBps, lastPurchaseCostMp: inventoryItems.lastPurchaseCostMp })
          .from(inventoryItems)
          .where(eq(inventoryItems.id, ln.inventoryItemId))
          .limit(1);
        const { factorToBaseTh } = await resolveItemUnitFactorTx(tx, input.outletId, ln.inventoryItemId, ln.unitCode);
        const estUnitCostMinor = Math.round((Number(item?.lastPurchaseCostMp ?? 0) * factorToBaseTh) / 1_000_000);
        const lineSub = Math.round((Number(ln.inputQtyTh) * estUnitCostMinor) / 1000);
        const lineTax = Math.round((lineSub * Number(item?.gstRateBps ?? 0)) / 10_000);
        subtotal += lineSub;
        tax += lineTax;

        await tx.insert(purchaseOrderItems).values({
          id: generateUuidV7(),
          tenantId: ctx.tenantId,
          outletId: input.outletId,
          poId,
          inventoryItemId: ln.inventoryItemId,
          unitCode: ln.unitCode,
          inputQtyTh: Number(ln.inputQtyTh),
          baseQtyTh: Number(ln.baseQtyTh),
          unitCostMinor: estUnitCostMinor,
          taxRateBps: Number(item?.gstRateBps ?? 0),
          lineTotalMinor: lineSub + lineTax,
          notes: ln.notes,
        });
      }

      await tx
        .update(purchaseOrders)
        .set({ subtotalMinor: subtotal, taxMinor: tax, totalMinor: subtotal + tax })
        .where(eq(purchaseOrders.id, poId));

      await tx
        .update(inventoryIndents)
        .set({ status: 'FULFILLED', updatedAt: sql`now()` })
        .where(eq(inventoryIndents.id, ind.id));

      return num;
    });

    revalidatePath('/inventory/indents');
    revalidatePath('/inventory/purchase-orders');
    return { ok: true, message: `Draft PO ${poNumber} created from indent.`, data: { poNumber } };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Conversion to PO failed.' };
  }
}

// ---------------------------------------------------------------------------
// 3. Purchase Orders
// ---------------------------------------------------------------------------

const poSchema = z.object({
  outletId: z.string().uuid(),
  supplierId: z.string().uuid(),
  expectedDate: z.string().optional().nullable(),
  notes: z.string().trim().max(400).default(''),
  items: z.array(
    z.object({
      inventoryItemId: z.string().uuid(),
      unitCode: z.string().trim().min(1).max(16),
      qty: z.number().positive(),
      unitCostRupees: z.number().min(0),
      taxPct: z.number().min(0).max(50).default(0),
    }),
  ).min(1).max(80),
});

export async function createPurchaseOrderAction(
  input: z.infer<typeof poSchema>,
): Promise<ActionResult<{ id: string; poNumber: string }>> {
  const parsed = poSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid PO data.' };
  }
  const d = parsed.data;
  const { ctx } = await requireOutletPermission(d.outletId, 'web.procurement.manage');

  try {
    const res = await withTenantTx(ctx.tenantId, async (tx) => {
      const settings = await loadFullInventorySettingsTx(tx, d.outletId);
      const poId = generateUuidV7();
      const poNumber = await nextInventoryDocNumberTx(tx, ctx.tenantId, d.outletId, 'PO');

      let subtotalMinor = 0;
      let taxMinor = 0;
      const prepared = [];
      for (const ln of d.items) {
        const { factorToBaseTh } = await resolveItemUnitFactorTx(tx, d.outletId, ln.inventoryItemId, ln.unitCode);
        const inputQtyTh = toThousandths(ln.qty);
        const baseQtyTh = Math.max(1, computeBaseQtyTh(inputQtyTh, factorToBaseTh));
        const unitCostMinor = Math.round(ln.unitCostRupees * 100);
        const lineSub = Math.round((inputQtyTh * unitCostMinor) / 1000);
        const taxRateBps = Math.round(ln.taxPct * 100);
        const lineTax = Math.round((lineSub * taxRateBps) / 10_000);
        subtotalMinor += lineSub;
        taxMinor += lineTax;
        prepared.push({ ln, inputQtyTh, baseQtyTh, unitCostMinor, taxRateBps, lineTotalMinor: lineSub + lineTax });
      }
      const totalMinor = subtotalMinor + taxMinor;
      const autoApprove =
        !settings.config.requirePoApproval ||
        (settings.config.poApprovalThresholdMinor > 0 && totalMinor <= settings.config.poApprovalThresholdMinor);

      await tx.insert(purchaseOrders).values({
        id: poId,
        tenantId: ctx.tenantId,
        outletId: d.outletId,
        poNumber,
        supplierId: d.supplierId,
        status: autoApprove ? 'APPROVED' : 'DRAFT',
        approvedBy: autoApprove ? ctx.fullName : null,
        approvedAt: autoApprove ? new Date() : null,
        expectedDate: d.expectedDate || null,
        subtotalMinor,
        taxMinor,
        totalMinor,
        notes: d.notes,
        createdByName: ctx.fullName,
      });

      for (const p of prepared) {
        await tx.insert(purchaseOrderItems).values({
          id: generateUuidV7(),
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          poId,
          inventoryItemId: p.ln.inventoryItemId,
          unitCode: p.ln.unitCode,
          inputQtyTh: p.inputQtyTh,
          baseQtyTh: p.baseQtyTh,
          unitCostMinor: p.unitCostMinor,
          taxRateBps: p.taxRateBps,
          lineTotalMinor: p.lineTotalMinor,
        });
      }

      return { id: poId, poNumber };
    });

    revalidatePath('/inventory/purchase-orders');
    return { ok: true, message: `Purchase Order ${res.poNumber} created.`, data: res };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to create PO.' };
  }
}

export async function updatePoStatusAction(input: {
  outletId: string;
  id: string;
  status: 'APPROVED' | 'SENT' | 'CANCELLED';
}): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(input.outletId, 'web.procurement.manage');
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(purchaseOrders)
      .set({
        status: input.status,
        ...(input.status === 'APPROVED' ? { approvedBy: ctx.fullName, approvedAt: sql`now()` } : {}),
        updatedAt: sql`now()`,
      })
      .where(and(eq(purchaseOrders.id, input.id), eq(purchaseOrders.outletId, input.outletId)));
  });
  revalidatePath('/inventory/purchase-orders');
  return { ok: true, message: `PO marked ${input.status.toLowerCase()}.` };
}

// ---------------------------------------------------------------------------
// 4. Purchases / GRN (Against PO or Direct Purchase)
// ---------------------------------------------------------------------------

const grnSchema = z.object({
  outletId: z.string().uuid(),
  poId: z.string().uuid().nullable().optional(),
  supplierId: z.string().uuid().nullable().optional(),
  isDirectPurchase: z.boolean().default(false),
  invoiceRef: z.string().trim().max(64).default(''),
  placeOfSupplyState: z.string().trim().max(32).optional().nullable(),
  freightRupees: z.number().min(0).default(0),
  discountRupees: z.number().min(0).default(0),
  paidRupees: z.number().min(0).default(0),
  paymentMode: z.string().trim().max(32).optional().nullable(),
  notes: z.string().trim().max(400).default(''),
  items: z.array(
    z.object({
      poItemId: z.string().uuid().nullable().optional(),
      inventoryItemId: z.string().uuid(),
      unitCode: z.string().trim().min(1).max(16),
      qty: z.number().positive(),
      unitCostRupees: z.number().min(0),
      discountRupees: z.number().min(0).default(0),
      taxPct: z.number().min(0).max(50).default(0),
      batchCode: z.string().trim().max(64).optional().nullable(),
      expiryDate: z.string().optional().nullable(),
    }),
  ).min(1).max(80),
});

export async function createGrnAction(
  input: z.infer<typeof grnSchema>,
): Promise<ActionResult<{ grnNumber: string }>> {
  const parsed = grnSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid GRN data.' };
  }
  const d = parsed.data;
  const { ctx } = await requireOutletPermission(d.outletId, 'web.procurement.manage');

  try {
    const grnNumber = await withTenantTx(ctx.tenantId, async (tx) => {
      await assertNotPeriodLockedTx(tx, d.outletId);
      const settings = await loadFullInventorySettingsTx(tx, d.outletId);

      if (d.isDirectPurchase && !d.poId && !settings.config.allowDirectPurchaseWithoutPo) {
        throw new Error('Direct purchases without a PO are disabled in Inventory Settings.');
      }
      if (settings.config.requireSupplierInvoiceRef && !d.invoiceRef.trim()) {
        throw new Error('Supplier invoice reference number is required by Inventory Settings.');
      }

      const [outletRow] = await tx
        .select({ gstStateCode: outlets.gstStateCode })
        .from(outlets)
        .where(eq(outlets.id, d.outletId))
        .limit(1);

      const grnId = generateUuidV7();
      const num = await nextInventoryDocNumberTx(tx, ctx.tenantId, d.outletId, 'GRN');

      const lineSubtotals: number[] = [];
      if (d.poId) {
        const [poHdr] = await tx
          .select({ id: purchaseOrders.id, status: purchaseOrders.status })
          .from(purchaseOrders)
          .where(and(eq(purchaseOrders.id, d.poId), eq(purchaseOrders.outletId, d.outletId)))
          .for('update')
          .limit(1);
        if (!poHdr || !['APPROVED', 'SENT', 'PARTIAL'].includes(poHdr.status)) {
          throw new Error('Purchase Order is not open for receiving.');
        }
      }

      const poItemQtyTotals = new Map<string, number>();
      const preparedBase = [];
      for (const ln of d.items) {
        const { factorToBaseTh } = await resolveItemUnitFactorTx(tx, d.outletId, ln.inventoryItemId, ln.unitCode);
        const inputQtyTh = toThousandths(ln.qty);
        const baseQtyTh = Math.max(1, computeBaseQtyTh(inputQtyTh, factorToBaseTh));
        const unitCostMinor = Math.round(ln.unitCostRupees * 100);
        const lineDiscMinor = Math.round(ln.discountRupees * 100);
        const gross = Math.round((inputQtyTh * unitCostMinor) / 1000);
        const taxable = Math.max(0, gross - lineDiscMinor);
        const taxRateBps = Math.round(ln.taxPct * 100);

        if (ln.poItemId) {
          if (!d.poId) {
            throw new Error('Cannot reference a PO line without a Purchase Order.');
          }
          const [poi] = await tx
            .select({
              inventoryItemId: purchaseOrderItems.inventoryItemId,
              baseQtyTh: purchaseOrderItems.baseQtyTh,
              receivedBaseTh: purchaseOrderItems.receivedBaseTh,
            })
            .from(purchaseOrderItems)
            .where(
              and(
                eq(purchaseOrderItems.id, ln.poItemId),
                eq(purchaseOrderItems.outletId, d.outletId),
                eq(purchaseOrderItems.poId, d.poId),
              ),
            )
            .for('update')
            .limit(1);
          if (!poi) {
            throw new Error('Purchase Order line not found for this outlet/PO.');
          }
          if (poi.inventoryItemId !== ln.inventoryItemId) {
            throw new Error('GRN item does not match the referenced Purchase Order line.');
          }
          const cumQty = (poItemQtyTotals.get(ln.poItemId) ?? 0) + baseQtyTh;
          poItemQtyTotals.set(ln.poItemId, cumQty);
          const maxAllowed = Math.round(
            Number(poi.baseQtyTh) * (1 + settings.config.allowOverReceiptPct / 100),
          );
          if (Number(poi.receivedBaseTh) + cumQty > maxAllowed) {
            throw new Error(
              `Over-receipt exceeds allowed tolerance (${settings.config.allowOverReceiptPct}%).`,
            );
          }
        }

        lineSubtotals.push(taxable);
        preparedBase.push({ ln, factorToBaseTh, inputQtyTh, baseQtyTh, unitCostMinor, lineDiscMinor, rawTaxable: taxable, taxRateBps });
      }

      const freightMinor = Math.round(d.freightRupees * 100);
      const headerDiscMinor = Math.round(d.discountRupees * 100);
      const subtotalMinor = lineSubtotals.reduce((a, b) => a + b, 0);
      const effectiveHeaderDisc = Math.min(headerDiscMinor, subtotalMinor);
      const discAllocs = allocateLandedCostMinor(lineSubtotals, effectiveHeaderDisc);

      const prepared = preparedBase.map((p, idx) => {
        const allocHeaderDisc = discAllocs[idx] ?? 0;
        const netTaxable = Math.max(0, p.rawTaxable - allocHeaderDisc);
        const gst = computeGstSplit(netTaxable, p.taxRateBps, outletRow?.gstStateCode, d.placeOfSupplyState);
        return { ...p, taxable: netTaxable, allocHeaderDisc, gst };
      });

      const netSubtotals = prepared.map((p) => p.taxable);
      const freightAllocs = settings.config.includeFreightInLandedCost
        ? allocateLandedCostMinor(netSubtotals, freightMinor)
        : netSubtotals.map(() => 0);

      const cgstMinor = prepared.reduce((a, p) => a + p.gst.cgstMinor, 0);
      const sgstMinor = prepared.reduce((a, p) => a + p.gst.sgstMinor, 0);
      const igstMinor = prepared.reduce((a, p) => a + p.gst.igstMinor, 0);
      const taxMinor = cgstMinor + sgstMinor + igstMinor;
      const totalMinor = Math.max(0, subtotalMinor - effectiveHeaderDisc + freightMinor + taxMinor);
      const paidMinor = Math.min(Math.round(d.paidRupees * 100), totalMinor);
      const paymentStatus = paidMinor >= totalMinor ? 'PAID' : paidMinor > 0 ? 'PARTIAL' : 'UNPAID';

      await tx.insert(goodsReceiptNotes).values({
        id: grnId,
        tenantId: ctx.tenantId,
        outletId: d.outletId,
        grnNumber: num,
        poId: d.poId || null,
        supplierId: d.supplierId || null,
        isDirectPurchase: d.isDirectPurchase || !d.poId,
        paymentStatus,
        paymentMode: d.paymentMode || null,
        paidMinor,
        invoiceRef: d.invoiceRef,
        placeOfSupplyState: d.placeOfSupplyState || null,
        subtotalMinor,
        discountMinor: effectiveHeaderDisc,
        freightMinor,
        taxMinor,
        cgstMinor,
        sgstMinor,
        igstMinor,
        roundOffMinor: 0,
        totalMinor,
        notes: d.notes,
        receivedBy: ctx.fullName,
      });

      if (paidMinor > 0 && d.supplierId) {
        await tx.insert(supplierPayments).values({
          id: generateUuidV7(),
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          supplierId: d.supplierId,
          grnId,
          amountMinor: paidMinor,
          paymentMode: d.paymentMode || 'BANK_TRANSFER',
          reference: d.invoiceRef || num,
          notes: `Upfront payment on ${num}`,
          paidBy: ctx.fullName,
        });
      }

      for (const [idx, p] of prepared.entries()) {
        const allocFreight = freightAllocs[idx] ?? 0;
        const costTaxAdd = settings.config.includeGstInCost ? p.gst.taxMinor : 0;
        const landedLineCostMinor = p.taxable + costTaxAdd + allocFreight;
        const landedUnitCostMp = Math.round((landedLineCostMinor * 1_000_000) / p.baseQtyTh);
        const batchCode = p.ln.batchCode?.trim() || `${num}-${idx + 1}`;

        await tx.insert(grnItems).values({
          id: generateUuidV7(),
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          grnId,
          poItemId: p.ln.poItemId || null,
          inventoryItemId: p.ln.inventoryItemId,
          unitCode: p.ln.unitCode,
          inputQtyTh: p.inputQtyTh,
          baseQtyTh: p.baseQtyTh,
          unitCostMinor: p.unitCostMinor,
          discountMinor: p.lineDiscMinor,
          taxRateBps: p.taxRateBps,
          cgstMinor: p.gst.cgstMinor,
          sgstMinor: p.gst.sgstMinor,
          igstMinor: p.gst.igstMinor,
          batchCode,
          expiryDate: p.ln.expiryDate || null,
          lineTotalMinor: p.taxable + p.gst.taxMinor,
        });

        await postStockMovementTx(tx, {
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          idempotencyKey: `GRN:${grnId}:${idx}`,
          inventoryItemId: p.ln.inventoryItemId,
          movementType: d.isDirectPurchase && !d.poId ? 'DIRECT_PURCHASE' : 'GRN',
          unitCode: p.ln.unitCode,
          inputQtyTh: p.inputQtyTh,
          baseDeltaTh: p.baseQtyTh,
          unitCostMp: landedUnitCostMp,
          updateCost: true,
          newBatch: {
            batchCode,
            expiryDate: p.ln.expiryDate || null,
            sourceType: 'GRN',
            sourceId: grnId,
            grnId,
          },
          referenceType: 'GRN',
          referenceId: grnId,
          notes: `Received ${num}${d.invoiceRef ? ` (Inv: ${d.invoiceRef})` : ''}`,
          actorName: ctx.fullName,
          skipCursorBump: true,
        });

        if (d.supplierId) {
          await tx.insert(supplierItemPrices).values({
            id: generateUuidV7(),
            tenantId: ctx.tenantId,
            outletId: d.outletId,
            supplierId: d.supplierId,
            inventoryItemId: p.ln.inventoryItemId,
            unitCode: p.ln.unitCode,
            unitCostMinor: p.unitCostMinor,
            baseUnitCostMp: computeBaseUnitCostMp(p.unitCostMinor, p.factorToBaseTh),
          });
        }

        if (p.ln.poItemId) {
          await tx
            .update(purchaseOrderItems)
            .set({ receivedBaseTh: sql`${purchaseOrderItems.receivedBaseTh} + ${p.baseQtyTh}` })
            .where(eq(purchaseOrderItems.id, p.ln.poItemId));
        }
      }

      if (d.poId) {
        const poLines = await tx
          .select({ baseQtyTh: purchaseOrderItems.baseQtyTh, receivedBaseTh: purchaseOrderItems.receivedBaseTh })
          .from(purchaseOrderItems)
          .where(eq(purchaseOrderItems.poId, d.poId));
        const allReceived = poLines.every((l) => Number(l.receivedBaseTh) >= Number(l.baseQtyTh));
        await tx
          .update(purchaseOrders)
          .set({ status: allReceived ? 'RECEIVED' : 'PARTIAL', updatedAt: sql`now()` })
          .where(eq(purchaseOrders.id, d.poId));
      }

      await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'inventory_version', 'INVENTORY_UPDATED');
      return num;
    });

    revalidatePath('/inventory/purchases');
    revalidatePath('/inventory/purchase-orders');
    revalidatePath('/inventory/raw-materials');
    revalidatePath('/inventory/low-stock');
    revalidatePath('/inventory/suppliers');
    return { ok: true, message: `GRN ${grnNumber} posted to stock.`, data: { grnNumber } };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to post GRN.' };
  }
}

// ---------------------------------------------------------------------------
// 5. Purchase Returns (Debit Notes)
// ---------------------------------------------------------------------------

const purchaseReturnSchema = z.object({
  outletId: z.string().uuid(),
  supplierId: z.string().uuid(),
  grnId: z.string().uuid().nullable().optional(),
  placeOfSupplyState: z.string().trim().max(32).optional().nullable(),
  reason: z.string().trim().min(2).max(200),
  items: z.array(
    z.object({
      inventoryItemId: z.string().uuid(),
      batchId: z.string().uuid().nullable().optional(),
      unitCode: z.string().trim().min(1).max(16),
      qty: z.number().positive(),
      unitCostRupees: z.number().min(0),
      taxPct: z.number().min(0).max(50).default(0),
    }),
  ).min(1).max(80),
});

export async function createPurchaseReturnAction(
  input: z.infer<typeof purchaseReturnSchema>,
): Promise<ActionResult<{ returnNumber: string }>> {
  const parsed = purchaseReturnSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid return data.' };
  }
  const d = parsed.data;
  const { ctx } = await requireOutletPermission(d.outletId, 'web.procurement.manage');

  try {
    const returnNumber = await withTenantTx(ctx.tenantId, async (tx) => {
      await assertNotPeriodLockedTx(tx, d.outletId);
      const settings = await loadFullInventorySettingsTx(tx, d.outletId);
      const [outletRow] = await tx
        .select({ gstStateCode: outlets.gstStateCode })
        .from(outlets)
        .where(eq(outlets.id, d.outletId))
        .limit(1);

      const retId = generateUuidV7();
      const num = await nextInventoryDocNumberTx(tx, ctx.tenantId, d.outletId, 'PRET');

      let subtotal = 0;
      let cgst = 0;
      let sgst = 0;
      let igst = 0;
      const prepared = [];
      for (const ln of d.items) {
        const { factorToBaseTh } = await resolveItemUnitFactorTx(tx, d.outletId, ln.inventoryItemId, ln.unitCode);
        const inputQtyTh = toThousandths(ln.qty);
        const baseQtyTh = Math.max(1, computeBaseQtyTh(inputQtyTh, factorToBaseTh));
        const unitCostMinor = Math.round(ln.unitCostRupees * 100);
        const taxable = Math.round((inputQtyTh * unitCostMinor) / 1000);
        const taxRateBps = Math.round(ln.taxPct * 100);
        const gst = computeGstSplit(taxable, taxRateBps, outletRow?.gstStateCode, d.placeOfSupplyState);
        subtotal += taxable;
        cgst += gst.cgstMinor;
        sgst += gst.sgstMinor;
        igst += gst.igstMinor;
        prepared.push({ ln, inputQtyTh, baseQtyTh, unitCostMinor, taxable, taxRateBps, gst });
      }
      const taxMinor = cgst + sgst + igst;
      const totalMinor = subtotal + taxMinor;

      await tx.insert(purchaseReturns).values({
        id: retId,
        tenantId: ctx.tenantId,
        outletId: d.outletId,
        returnNumber: num,
        grnId: d.grnId || null,
        supplierId: d.supplierId,
        subtotalMinor: subtotal,
        taxMinor,
        cgstMinor: cgst,
        sgstMinor: sgst,
        igstMinor: igst,
        totalMinor,
        status: 'POSTED',
        reason: d.reason,
        createdBy: ctx.fullName,
      });

      for (const [idx, p] of prepared.entries()) {
        await tx.insert(purchaseReturnItems).values({
          id: generateUuidV7(),
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          returnId: retId,
          inventoryItemId: p.ln.inventoryItemId,
          batchId: p.ln.batchId || null,
          unitCode: p.ln.unitCode,
          inputQtyTh: p.inputQtyTh,
          baseQtyTh: p.baseQtyTh,
          unitCostMinor: p.unitCostMinor,
          taxRateBps: p.taxRateBps,
          taxMinor: p.gst.taxMinor,
          lineTotalMinor: p.taxable + p.gst.taxMinor,
        });

        await postStockMovementTx(tx, {
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          idempotencyKey: `PRET:${retId}:${idx}`,
          inventoryItemId: p.ln.inventoryItemId,
          movementType: 'PURCHASE_RETURN',
          unitCode: p.ln.unitCode,
          inputQtyTh: p.inputQtyTh,
          baseDeltaTh: -p.baseQtyTh,
          batchId: p.ln.batchId || null,
          referenceType: 'PURCHASE_RETURN',
          referenceId: retId,
          notes: `Return ${num}: ${d.reason}`,
          actorName: ctx.fullName,
          enforceNonNegative: settings.config.blockNegativeBackofficeMoves,
          skipCursorBump: true,
        });
      }

      await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'inventory_version', 'INVENTORY_UPDATED');
      return num;
    });

    revalidatePath('/inventory/purchase-returns');
    revalidatePath('/inventory/raw-materials');
    return { ok: true, message: `Purchase return ${returnNumber} posted.`, data: { returnNumber } };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Purchase return failed.' };
  }
}
