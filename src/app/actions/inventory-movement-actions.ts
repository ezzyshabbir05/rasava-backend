'use server';

import { revalidatePath } from 'next/cache';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  inventoryItems,
  inventoryItemUnits,
  outlets,
  rawMaterialSaleItems,
  rawMaterialSaleReturnItems,
  rawMaterialSaleReturns,
  rawMaterialSales,
  stockTransferItems,
  stockTransfers,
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
  computeBaseQtyTh,
  computeCostMinorFromBase,
  computeGstSplit,
  toThousandths,
} from '@/lib/inventory-settings';
import { generateUuidV7 } from '@/lib/station/crypto';
import type { ActionResult } from './auth-actions';

// ---------------------------------------------------------------------------
// 1. Internal Transfers (INTRA_OUTLET area-to-area & INTER_OUTLET CK <-> branch)
// ---------------------------------------------------------------------------

const createTransferSchema = z.object({
  outletId: z.string().uuid(),
  transferScope: z.enum(['INTRA_OUTLET', 'INTER_OUTLET']),
  fromStorageArea: z.string().trim().max(60).optional().nullable(),
  toStorageArea: z.string().trim().max(60).optional().nullable(),
  toOutletId: z.string().uuid().nullable().optional(),
  notes: z.string().trim().max(400).default(''),
  dispatchNow: z.boolean().default(true),
  items: z.array(
    z.object({
      inventoryItemId: z.string().uuid(),
      unitCode: z.string().trim().min(1).max(16),
      qty: z.number().positive(),
      notes: z.string().trim().max(200).default(''),
    }),
  ).min(1).max(80),
});

export async function createStockTransferAction(
  input: z.infer<typeof createTransferSchema>,
): Promise<ActionResult<{ transferNumber: string }>> {
  const parsed = createTransferSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid transfer data.' };
  }
  const d = parsed.data;
  const { ctx } = await requireOutletPermission(d.outletId, 'web.inventory.manage');

  if (d.transferScope === 'INTRA_OUTLET' && (!d.fromStorageArea || !d.toStorageArea || d.fromStorageArea === d.toStorageArea)) {
    return { ok: false, error: 'Select two different storage areas for an area transfer.' };
  }
  if (d.transferScope === 'INTER_OUTLET' && (!d.toOutletId || d.toOutletId === d.outletId)) {
    return { ok: false, error: 'Select a valid destination outlet for an inter-outlet transfer.' };
  }

  try {
    const transferNumber = await withTenantTx(ctx.tenantId, async (tx) => {
      await assertNotPeriodLockedTx(tx, d.outletId);
      const settings = await loadFullInventorySettingsTx(tx, d.outletId);
      const trfId = generateUuidV7();
      const num = await nextInventoryDocNumberTx(tx, ctx.tenantId, d.outletId, 'TRF');

      let subtotal = 0;
      let markupMinor = 0;
      const prepared = [];
      for (const ln of d.items) {
        const [item] = await tx
          .select({ avgUnitCostMp: inventoryItems.avgUnitCostMp, name: inventoryItems.name })
          .from(inventoryItems)
          .where(and(eq(inventoryItems.id, ln.inventoryItemId), eq(inventoryItems.outletId, d.outletId)))
          .limit(1);
        if (!item) throw new Error('Inventory item not found.');

        const { factorToBaseTh } = await resolveItemUnitFactorTx(tx, d.outletId, ln.inventoryItemId, ln.unitCode);
        const inputQtyTh = toThousandths(ln.qty);
        const baseQtyTh = Math.max(1, computeBaseQtyTh(inputQtyTh, factorToBaseTh));
        const unitCostMp = Number(item.avgUnitCostMp);
        const baseCostMinor = computeCostMinorFromBase(baseQtyTh, unitCostMp);
        const lineMarkup =
          d.transferScope === 'INTER_OUTLET' && settings.config.transferPricingMode === 'COST_PLUS_PCT'
            ? Math.round((baseCostMinor * settings.config.transferMarkupPct) / 100)
            : 0;
        subtotal += baseCostMinor;
        markupMinor += lineMarkup;
        prepared.push({ ln, inputQtyTh, baseQtyTh, unitCostMp, transferPriceMinor: baseCostMinor + lineMarkup });
      }

      const initialStatus =
        d.transferScope === 'INTRA_OUTLET' && d.dispatchNow
          ? 'RECEIVED'
          : d.dispatchNow
            ? 'IN_TRANSIT'
            : 'DRAFT';

      await tx.insert(stockTransfers).values({
        id: trfId,
        tenantId: ctx.tenantId,
        outletId: d.outletId,
        transferNumber: num,
        transferScope: d.transferScope,
        fromStorageArea: d.fromStorageArea || null,
        toStorageArea: d.toStorageArea || null,
        toOutletId: d.transferScope === 'INTER_OUTLET' ? d.toOutletId || null : null,
        status: initialStatus,
        subtotalMinor: subtotal,
        markupMinor,
        totalMinor: subtotal + markupMinor,
        notes: d.notes,
        dispatchedBy: ctx.fullName,
        dispatchedAt: d.dispatchNow ? new Date() : null,
        receivedBy: initialStatus === 'RECEIVED' ? ctx.fullName : null,
        receivedAt: initialStatus === 'RECEIVED' ? new Date() : null,
      });

      for (const [idx, p] of prepared.entries()) {
        await tx.insert(stockTransferItems).values({
          id: generateUuidV7(),
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          transferId: trfId,
          inventoryItemId: p.ln.inventoryItemId,
          unitCode: p.ln.unitCode,
          inputQtyTh: p.inputQtyTh,
          baseQtyTh: p.baseQtyTh,
          receivedBaseTh: initialStatus === 'RECEIVED' ? p.baseQtyTh : 0,
          unitCostMp: p.unitCostMp,
          transferPriceMinor: p.transferPriceMinor,
          notes: p.ln.notes,
        });

        if (d.dispatchNow) {
          if (d.transferScope === 'INTRA_OUTLET') {
            // Net zero total item stock — shift between storage areas cleanly
            await tx.execute(sql`
              INSERT INTO stock_area_balances (tenant_id, outlet_id, inventory_item_id, storage_area, qty_th)
              VALUES (${ctx.tenantId}::uuid, ${d.outletId}::uuid, ${p.ln.inventoryItemId}::uuid, ${d.fromStorageArea!}, ${-p.baseQtyTh})
              ON CONFLICT (outlet_id, inventory_item_id, storage_area) DO UPDATE
                SET qty_th = stock_area_balances.qty_th - ${p.baseQtyTh}, updated_at = now()
            `);
            await tx.execute(sql`
              INSERT INTO stock_area_balances (tenant_id, outlet_id, inventory_item_id, storage_area, qty_th)
              VALUES (${ctx.tenantId}::uuid, ${d.outletId}::uuid, ${p.ln.inventoryItemId}::uuid, ${d.toStorageArea!}, ${p.baseQtyTh})
              ON CONFLICT (outlet_id, inventory_item_id, storage_area) DO UPDATE
                SET qty_th = stock_area_balances.qty_th + ${p.baseQtyTh}, updated_at = now()
            `);
          } else {
            await postStockMovementTx(tx, {
              tenantId: ctx.tenantId,
              outletId: d.outletId,
              idempotencyKey: `TRF:${trfId}:OUT:${idx}`,
              inventoryItemId: p.ln.inventoryItemId,
              movementType: 'TRANSFER_OUT',
              unitCode: p.ln.unitCode,
              inputQtyTh: p.inputQtyTh,
              baseDeltaTh: -p.baseQtyTh,
              storageArea: d.fromStorageArea || null,
              referenceType: 'TRANSFER',
              referenceId: trfId,
              notes: `Transfer out ${num}`,
              actorName: ctx.fullName,
              enforceNonNegative: settings.config.blockNegativeBackofficeMoves,
              skipCursorBump: true,
            });
          }
        }
      }

      if (d.dispatchNow && d.transferScope === 'INTER_OUTLET') {
        await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'inventory_version', 'INVENTORY_UPDATED');
      }
      return num;
    });

    revalidatePath('/inventory/transfers');
    revalidatePath('/inventory/raw-materials');
    return { ok: true, message: `Transfer ${transferNumber} recorded.`, data: { transferNumber } };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Transfer failed.' };
  }
}

export async function receiveInterOutletTransferAction(input: {
  outletId: string;
  transferId: string;
}): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(input.outletId, 'web.inventory.manage');
  try {
    await withTenantTx(ctx.tenantId, async (tx) => {
      const [trf] = await tx
        .select()
        .from(stockTransfers)
        .where(
          and(
            eq(stockTransfers.id, input.transferId),
            eq(stockTransfers.toOutletId, input.outletId),
          ),
        )
        .for('update')
        .limit(1);
      if (!trf || trf.status !== 'IN_TRANSIT' || !trf.toOutletId) {
        throw new Error('Transfer is not awaiting receipt at this outlet.');
      }

      await assertNotPeriodLockedTx(tx, trf.toOutletId);
      const lines = await tx
        .select()
        .from(stockTransferItems)
        .where(eq(stockTransferItems.transferId, trf.id));

      for (const [idx, ln] of lines.entries()) {
        const [srcItem] = await tx
          .select({
            id: inventoryItems.id,
            name: inventoryItems.name,
            sku: inventoryItems.sku,
            barcode: inventoryItems.barcode,
            itemClass: inventoryItems.itemClass,
            hsnCode: inventoryItems.hsnCode,
            gstRateBps: inventoryItems.gstRateBps,
            trackExpiry: inventoryItems.trackExpiry,
            baseUnitCode: inventoryItems.baseUnitCode,
            category: inventoryItems.category,
          })
          .from(inventoryItems)
          .where(eq(inventoryItems.id, ln.inventoryItemId))
          .limit(1);
        if (!srcItem) continue;

        let destItem: { id: string; baseUnitCode: string } | undefined;
        if (srcItem.sku) {
          [destItem] = await tx
            .select({ id: inventoryItems.id, baseUnitCode: inventoryItems.baseUnitCode })
            .from(inventoryItems)
            .where(
              and(
                eq(inventoryItems.outletId, trf.toOutletId),
                sql`lower(${inventoryItems.sku}) = lower(${srcItem.sku})`,
                eq(inventoryItems.isActive, true),
              ),
            )
            .limit(1);
        }
        if (!destItem && srcItem.barcode) {
          [destItem] = await tx
            .select({ id: inventoryItems.id, baseUnitCode: inventoryItems.baseUnitCode })
            .from(inventoryItems)
            .where(
              and(
                eq(inventoryItems.outletId, trf.toOutletId),
                eq(inventoryItems.barcode, srcItem.barcode),
                eq(inventoryItems.isActive, true),
              ),
            )
            .limit(1);
        }
        if (!destItem) {
          [destItem] = await tx
            .select({ id: inventoryItems.id, baseUnitCode: inventoryItems.baseUnitCode })
            .from(inventoryItems)
            .where(
              and(
                eq(inventoryItems.outletId, trf.toOutletId),
                sql`lower(${inventoryItems.name}) = lower(${srcItem.name})`,
                eq(inventoryItems.isActive, true),
              ),
            )
            .limit(1);
        }

        if (destItem && destItem.baseUnitCode.toLowerCase() !== srcItem.baseUnitCode.toLowerCase()) {
          throw new Error(
            `Unit mismatch for "${srcItem.name}": source is ${srcItem.baseUnitCode}, destination is ${destItem.baseUnitCode}. Align base units before receiving.`,
          );
        }

        if (!destItem) {
          const newItemId = generateUuidV7();
          await tx.insert(inventoryItems).values({
            id: newItemId,
            tenantId: ctx.tenantId,
            outletId: trf.toOutletId,
            name: srcItem.name,
            sku: srcItem.sku,
            barcode: srcItem.barcode,
            category: srcItem.category,
            itemClass: srcItem.itemClass,
            hsnCode: srcItem.hsnCode,
            gstRateBps: srcItem.gstRateBps,
            trackExpiry: srcItem.trackExpiry,
            baseUnitCode: srcItem.baseUnitCode,
            storageArea: trf.toStorageArea || 'Dry Store',
          });
          const srcUnits = await tx
            .select()
            .from(inventoryItemUnits)
            .where(eq(inventoryItemUnits.inventoryItemId, srcItem.id));
          for (const u of srcUnits) {
            await tx
              .insert(inventoryItemUnits)
              .values({
                id: generateUuidV7(),
                tenantId: ctx.tenantId,
                outletId: trf.toOutletId,
                inventoryItemId: newItemId,
                unitCode: u.unitCode,
                factorToBaseTh: u.factorToBaseTh,
                isPurchaseDefault: u.isPurchaseDefault,
                isRecipeDefault: u.isRecipeDefault,
                isCountDefault: u.isCountDefault,
              })
              .onConflictDoNothing();
          }
          destItem = { id: newItemId, baseUnitCode: srcItem.baseUnitCode };
        }

        const unitCostMp =
          Number(ln.baseQtyTh) > 0
            ? Math.round((Number(ln.transferPriceMinor) * 1_000_000) / Number(ln.baseQtyTh))
            : Number(ln.unitCostMp);

        await postStockMovementTx(tx, {
          tenantId: ctx.tenantId,
          outletId: trf.toOutletId,
          idempotencyKey: `TRF:${trf.id}:IN:${idx}`,
          inventoryItemId: destItem.id,
          movementType: 'TRANSFER_IN',
          unitCode: srcItem.baseUnitCode,
          inputQtyTh: Number(ln.baseQtyTh),
          baseDeltaTh: Number(ln.baseQtyTh),
          unitCostMp,
          updateCost: true,
          newBatch: {
            batchCode: `${trf.transferNumber}-${idx + 1}`,
            sourceType: 'TRANSFER',
            sourceId: trf.id,
          },
          storageArea: trf.toStorageArea || null,
          referenceType: 'TRANSFER',
          referenceId: trf.id,
          notes: `Received from ${trf.transferNumber}`,
          actorName: ctx.fullName,
          skipCursorBump: true,
        });

        await tx
          .update(stockTransferItems)
          .set({ receivedBaseTh: Number(ln.baseQtyTh), targetInventoryItemId: destItem.id })
          .where(eq(stockTransferItems.id, ln.id));
      }

      const [updatedTrf] = await tx
        .update(stockTransfers)
        .set({ status: 'RECEIVED', receivedBy: ctx.fullName, receivedAt: sql`now()`, updatedAt: sql`now()` })
        .where(and(eq(stockTransfers.id, trf.id), eq(stockTransfers.status, 'IN_TRANSIT')))
        .returning({ id: stockTransfers.id });
      if (!updatedTrf) {
        throw new Error('Transfer was already received.');
      }

      await bumpCursorAndNotify(tx, ctx.tenantId, trf.toOutletId, 'inventory_version', 'INVENTORY_UPDATED');
    });

    revalidatePath('/inventory/transfers');
    revalidatePath('/inventory/raw-materials');
    return { ok: true, message: 'Transfer received into destination stock.' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to receive transfer.' };
  }
}

// ---------------------------------------------------------------------------
// 2. Raw Material Sales & Returns
// ---------------------------------------------------------------------------

const rmSaleSchema = z.object({
  outletId: z.string().uuid(),
  buyerId: z.string().uuid().nullable().optional(),
  buyerName: z.string().trim().min(1).max(120),
  buyerGstin: z.string().trim().toUpperCase().max(15).optional().nullable(),
  placeOfSupplyState: z.string().trim().max(32).optional().nullable(),
  paymentMode: z.string().trim().max(32).optional().nullable(),
  paidRupees: z.number().min(0).default(0),
  notes: z.string().trim().max(400).default(''),
  items: z.array(
    z.object({
      inventoryItemId: z.string().uuid(),
      unitCode: z.string().trim().min(1).max(16),
      qty: z.number().positive(),
      unitPriceRupees: z.number().min(0),
      taxPct: z.number().min(0).max(50).default(0),
    }),
  ).min(1).max(80),
});

export async function createRawMaterialSaleAction(
  input: z.infer<typeof rmSaleSchema>,
): Promise<ActionResult<{ invoiceNumber: string }>> {
  const parsed = rmSaleSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid raw material sale.' };
  }
  const d = parsed.data;
  const { ctx } = await requireOutletPermission(d.outletId, 'web.inventory.manage');

  try {
    const invoiceNumber = await withTenantTx(ctx.tenantId, async (tx) => {
      await assertNotPeriodLockedTx(tx, d.outletId);
      const settings = await loadFullInventorySettingsTx(tx, d.outletId);
      if (!settings.config.allowRawMaterialSales) {
        throw new Error('Raw Material Sales are disabled in Inventory Settings.');
      }

      const [outletRow] = await tx
        .select({ gstStateCode: outlets.gstStateCode })
        .from(outlets)
        .where(eq(outlets.id, d.outletId))
        .limit(1);

      const saleId = generateUuidV7();
      const num = await nextInventoryDocNumberTx(tx, ctx.tenantId, d.outletId, 'RMS');

      let subtotal = 0;
      let cgst = 0;
      let sgst = 0;
      let igst = 0;
      const prepared = [];
      for (const ln of d.items) {
        const { factorToBaseTh } = await resolveItemUnitFactorTx(tx, d.outletId, ln.inventoryItemId, ln.unitCode);
        const inputQtyTh = toThousandths(ln.qty);
        const baseQtyTh = Math.max(1, computeBaseQtyTh(inputQtyTh, factorToBaseTh));
        const unitPriceMinor = Math.round(ln.unitPriceRupees * 100);
        const taxable = Math.round((inputQtyTh * unitPriceMinor) / 1000);
        const taxRateBps = Math.round(ln.taxPct * 100);
        const gst = computeGstSplit(taxable, taxRateBps, outletRow?.gstStateCode, d.placeOfSupplyState);
        subtotal += taxable;
        cgst += gst.cgstMinor;
        sgst += gst.sgstMinor;
        igst += gst.igstMinor;
        prepared.push({ ln, inputQtyTh, baseQtyTh, unitPriceMinor, taxable, taxRateBps, gst });
      }
      const taxMinor = cgst + sgst + igst;
      const totalMinor = subtotal + taxMinor;
      const paidMinor = Math.round(d.paidRupees * 100);
      const paymentStatus = paidMinor >= totalMinor ? 'PAID' : paidMinor > 0 ? 'PARTIAL' : 'UNPAID';

      await tx.insert(rawMaterialSales).values({
        id: saleId,
        tenantId: ctx.tenantId,
        outletId: d.outletId,
        invoiceNumber: num,
        buyerId: d.buyerId || null,
        buyerName: d.buyerName,
        buyerGstin: d.buyerGstin || null,
        placeOfSupplyState: d.placeOfSupplyState || null,
        paymentStatus,
        paymentMode: d.paymentMode || null,
        paidMinor,
        subtotalMinor: subtotal,
        discountMinor: 0,
        taxMinor,
        cgstMinor: cgst,
        sgstMinor: sgst,
        igstMinor: igst,
        totalMinor,
        status: 'POSTED',
        notes: d.notes,
        createdBy: ctx.fullName,
      });

      for (const [idx, p] of prepared.entries()) {
        const res = await postStockMovementTx(tx, {
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          idempotencyKey: `RMS:${saleId}:${idx}`,
          inventoryItemId: p.ln.inventoryItemId,
          movementType: 'RM_SALE',
          unitCode: p.ln.unitCode,
          inputQtyTh: p.inputQtyTh,
          baseDeltaTh: -p.baseQtyTh,
          referenceType: 'RM_SALE',
          referenceId: saleId,
          notes: `Sale ${num} to ${d.buyerName}`,
          actorName: ctx.fullName,
          enforceNonNegative: settings.config.blockNegativeBackofficeMoves,
          skipCursorBump: true,
        });

        await tx.insert(rawMaterialSaleItems).values({
          id: generateUuidV7(),
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          saleId,
          inventoryItemId: p.ln.inventoryItemId,
          batchId: res.batchId,
          unitCode: p.ln.unitCode,
          inputQtyTh: p.inputQtyTh,
          baseQtyTh: p.baseQtyTh,
          unitPriceMinor: p.unitPriceMinor,
          taxRateBps: p.taxRateBps,
          cgstMinor: p.gst.cgstMinor,
          sgstMinor: p.gst.sgstMinor,
          igstMinor: p.gst.igstMinor,
          lineTotalMinor: p.taxable + p.gst.taxMinor,
        });
      }

      await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'inventory_version', 'INVENTORY_UPDATED');
      return num;
    });

    revalidatePath('/inventory/sales');
    revalidatePath('/inventory/raw-materials');
    return { ok: true, message: `Raw material invoice ${invoiceNumber} posted.`, data: { invoiceNumber } };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Raw material sale failed.' };
  }
}

const rmSaleReturnSchema = z.object({
  outletId: z.string().uuid(),
  saleId: z.string().uuid().nullable().optional(),
  buyerId: z.string().uuid().nullable().optional(),
  restockMode: z.enum(['RESTOCK', 'WASTE']).default('RESTOCK'),
  reason: z.string().trim().min(2).max(200),
  items: z.array(
    z.object({
      inventoryItemId: z.string().uuid(),
      unitCode: z.string().trim().min(1).max(16),
      qty: z.number().positive(),
      unitPriceRupees: z.number().min(0),
      taxPct: z.number().min(0).max(50).default(0),
    }),
  ).min(1).max(80),
});

export async function createRawMaterialSaleReturnAction(
  input: z.infer<typeof rmSaleReturnSchema>,
): Promise<ActionResult<{ returnNumber: string }>> {
  const parsed = rmSaleReturnSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid sales return.' };
  }
  const d = parsed.data;
  const { ctx } = await requireOutletPermission(d.outletId, 'web.inventory.manage');

  try {
    const returnNumber = await withTenantTx(ctx.tenantId, async (tx) => {
      await assertNotPeriodLockedTx(tx, d.outletId);
      const retId = generateUuidV7();
      const num = await nextInventoryDocNumberTx(tx, ctx.tenantId, d.outletId, 'RMSR');

      const [outletRow] = await tx
        .select({ gstStateCode: outlets.gstStateCode })
        .from(outlets)
        .where(eq(outlets.id, d.outletId))
        .limit(1);
      let placeOfSupply: string | null = null;
      if (d.saleId) {
        const [saleRow] = await tx
          .select({ placeOfSupplyState: rawMaterialSales.placeOfSupplyState })
          .from(rawMaterialSales)
          .where(and(eq(rawMaterialSales.id, d.saleId), eq(rawMaterialSales.outletId, d.outletId)))
          .limit(1);
        placeOfSupply = saleRow?.placeOfSupplyState ?? null;
      }

      let subtotal = 0;
      let cgst = 0;
      let sgst = 0;
      let igst = 0;
      const prepared = [];
      for (const ln of d.items) {
        const { factorToBaseTh } = await resolveItemUnitFactorTx(tx, d.outletId, ln.inventoryItemId, ln.unitCode);
        const inputQtyTh = toThousandths(ln.qty);
        const baseQtyTh = Math.max(1, computeBaseQtyTh(inputQtyTh, factorToBaseTh));
        const unitPriceMinor = Math.round(ln.unitPriceRupees * 100);
        const taxable = Math.round((inputQtyTh * unitPriceMinor) / 1000);
        const taxRateBps = Math.round(ln.taxPct * 100);
        const gst = computeGstSplit(taxable, taxRateBps, outletRow?.gstStateCode ?? null, placeOfSupply);
        subtotal += taxable;
        cgst += gst.cgstMinor;
        sgst += gst.sgstMinor;
        igst += gst.igstMinor;
        prepared.push({ ln, inputQtyTh, baseQtyTh, unitPriceMinor, taxable, taxRateBps, gst });
      }
      const taxMinor = cgst + sgst + igst;

      await tx.insert(rawMaterialSaleReturns).values({
        id: retId,
        tenantId: ctx.tenantId,
        outletId: d.outletId,
        returnNumber: num,
        saleId: d.saleId || null,
        buyerId: d.buyerId || null,
        restockMode: d.restockMode,
        subtotalMinor: subtotal,
        taxMinor,
        cgstMinor: cgst,
        sgstMinor: sgst,
        igstMinor: igst,
        totalMinor: subtotal + taxMinor,
        status: 'POSTED',
        reason: d.reason,
        createdBy: ctx.fullName,
      });

      for (const [idx, p] of prepared.entries()) {
        await tx.insert(rawMaterialSaleReturnItems).values({
          id: generateUuidV7(),
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          returnId: retId,
          inventoryItemId: p.ln.inventoryItemId,
          unitCode: p.ln.unitCode,
          inputQtyTh: p.inputQtyTh,
          baseQtyTh: p.baseQtyTh,
          unitPriceMinor: p.unitPriceMinor,
          taxRateBps: p.taxRateBps,
          taxMinor: p.gst.taxMinor,
          lineTotalMinor: p.taxable + p.gst.taxMinor,
        });

        if (d.restockMode === 'RESTOCK') {
          await postStockMovementTx(tx, {
            tenantId: ctx.tenantId,
            outletId: d.outletId,
            idempotencyKey: `RMSR:${retId}:${idx}`,
            inventoryItemId: p.ln.inventoryItemId,
            movementType: 'RM_SALE_RETURN',
            unitCode: p.ln.unitCode,
            inputQtyTh: p.inputQtyTh,
            baseDeltaTh: p.baseQtyTh,
            newBatch: {
              batchCode: `${num}-${idx + 1}`,
              sourceType: 'RM_SALE_RETURN',
              sourceId: retId,
            },
            referenceType: 'RM_SALE_RETURN',
            referenceId: retId,
            notes: `Sales return ${num}: ${d.reason}`,
            actorName: ctx.fullName,
            skipCursorBump: true,
          });
        }
      }

      if (d.restockMode === 'RESTOCK') {
        await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'inventory_version', 'INVENTORY_UPDATED');
      }
      return num;
    });

    revalidatePath('/inventory/sales');
    revalidatePath('/inventory/raw-materials');
    return { ok: true, message: `Sales return ${returnNumber} posted.`, data: { returnNumber } };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Sales return failed.' };
  }
}
