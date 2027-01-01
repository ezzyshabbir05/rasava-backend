'use server';

import { revalidatePath } from 'next/cache';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  inventoryItems,
  inventoryItemUnits,
  productionBatches,
  productionBatchInputs,
  recipeLines,
  recipes,
  stockAreaBalances,
  stockBatches,
  stockConversionLines,
  stockConversions,
  stockCountItems,
  stockCounts,
  wastageLogs,
} from '@/db/schema';
import { bumpCursorAndNotify, recordAudit, withTenantTx } from '@/db/rls';
import { requireOutletPermission } from '@/lib/authz';
import {
  assertNotPeriodLockedTx,
  loadFullInventorySettingsTx,
  nextInventoryDocNumberTx,
  postStockMovementTx,
  resolveItemUnitFactorTx,
} from '@/lib/inventory-engine';
import {
  computeAuditRowVariance,
  computeBaseQtyTh,
  ITEM_CLASSES,
  toThousandths,
  WASTAGE_TYPES,
} from '@/lib/inventory-settings';
import { generateUuidV7 } from '@/lib/station/crypto';
import type { ActionResult } from './auth-actions';

// ---------------------------------------------------------------------------
// 1. Raw Materials & Unit Conversions
// ---------------------------------------------------------------------------

const unitInputSchema = z.object({
  unitCode: z.string().trim().min(1).max(16),
  factorToBaseTh: z.number().int().min(1),
  isPurchaseDefault: z.boolean().default(false),
  isRecipeDefault: z.boolean().default(false),
  isCountDefault: z.boolean().default(false),
});

const rawMaterialSchema = z.object({
  outletId: z.string().uuid(),
  id: z.string().uuid().optional(),
  sku: z.string().trim().max(48).optional().nullable(),
  barcode: z.string().trim().max(64).optional().nullable(),
  name: z.string().trim().min(1).max(120),
  category: z.string().trim().min(1).max(60).default('General'),
  department: z.string().trim().max(60).optional().nullable(),
  storageArea: z.string().trim().min(1).max(60).default('Dry Store'),
  itemClass: z.enum(ITEM_CLASSES).default('RAW'),
  baseUnitCode: z.string().trim().min(1).max(16).default('g'),
  hsnCode: z.string().trim().max(16).optional().nullable(),
  gstRateBps: z.number().int().min(0).max(5000).default(0),
  prepYieldBps: z.number().int().min(1000).max(10_000).default(10_000),
  shelfLifeDays: z.number().int().min(0).max(3650).nullable().optional(),
  trackExpiry: z.boolean().default(false),
  minShelfLifeDays: z.number().int().min(0).max(3650).default(0),
  preferredSupplierId: z.string().uuid().nullable().optional(),
  parLevelTh: z.number().int().min(0).default(0),
  reorderLevelTh: z.number().int().min(0).default(0),
  avgUnitCostMp: z.number().int().min(0).default(0),
  isSellableRaw: z.boolean().default(false),
  notes: z.string().trim().max(500).default(''),
  openingStockQtyTh: z.number().int().min(0).default(0),
  units: z.array(unitInputSchema).max(12).default([]),
});

export async function upsertRawMaterialAction(
  input: z.infer<typeof rawMaterialSchema>,
): Promise<ActionResult<{ id: string }>> {
  const parsed = rawMaterialSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid raw material data.' };
  }
  const d = parsed.data;
  const { ctx, outlet } = await requireOutletPermission(d.outletId, 'web.inventory.manage');

  try {
    const id = await withTenantTx(ctx.tenantId, async (tx) => {
      let itemId = d.id ?? generateUuidV7();
      if (d.id) {
        await tx
          .update(inventoryItems)
          .set({
            sku: d.sku || null,
            barcode: d.barcode || null,
            name: d.name,
            category: d.category,
            department: d.department || null,
            storageArea: d.storageArea,
            itemClass: d.itemClass,
            baseUnitCode: d.baseUnitCode,
            hsnCode: d.hsnCode || null,
            gstRateBps: d.gstRateBps,
            prepYieldBps: d.prepYieldBps,
            shelfLifeDays: d.shelfLifeDays ?? null,
            trackExpiry: d.trackExpiry,
            minShelfLifeDays: d.minShelfLifeDays,
            preferredSupplierId: d.preferredSupplierId || null,
            parLevelTh: d.parLevelTh,
            reorderLevelTh: d.reorderLevelTh,
            isSellableRaw: d.isSellableRaw,
            notes: d.notes,
            ...(d.avgUnitCostMp > 0 ? { avgUnitCostMp: d.avgUnitCostMp } : {}),
            version: sql`${inventoryItems.version} + 1`,
            updatedAt: sql`now()`,
          })
          .where(and(eq(inventoryItems.id, d.id), eq(inventoryItems.outletId, d.outletId)));
      } else {
        await tx.insert(inventoryItems).values({
          id: itemId,
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          sku: d.sku || null,
          barcode: d.barcode || null,
          name: d.name,
          category: d.category,
          department: d.department || null,
          storageArea: d.storageArea,
          itemClass: d.itemClass,
          baseUnitCode: d.baseUnitCode,
          hsnCode: d.hsnCode || null,
          gstRateBps: d.gstRateBps,
          prepYieldBps: d.prepYieldBps,
          shelfLifeDays: d.shelfLifeDays ?? null,
          trackExpiry: d.trackExpiry,
          minShelfLifeDays: d.minShelfLifeDays,
          preferredSupplierId: d.preferredSupplierId || null,
          parLevelTh: d.parLevelTh,
          reorderLevelTh: d.reorderLevelTh,
          avgUnitCostMp: d.avgUnitCostMp,
          lastPurchaseCostMp: d.avgUnitCostMp,
          isSellableRaw: d.isSellableRaw,
          notes: d.notes,
        });

        if (d.openingStockQtyTh > 0) {
          await assertNotPeriodLockedTx(tx, d.outletId);
          await postStockMovementTx(tx, {
            tenantId: ctx.tenantId,
            outletId: d.outletId,
            idempotencyKey: `OPEN:${itemId}`,
            inventoryItemId: itemId,
            movementType: 'OPENING',
            unitCode: d.baseUnitCode,
            inputQtyTh: d.openingStockQtyTh,
            baseDeltaTh: d.openingStockQtyTh,
            unitCostMp: d.avgUnitCostMp,
            updateCost: d.avgUnitCostMp > 0,
            newBatch: {
              batchCode: `OPEN-${d.sku || itemId.slice(-6).toUpperCase()}`,
              sourceType: 'OPENING',
            },
            storageArea: d.storageArea,
            referenceType: 'OPENING_STOCK',
            referenceId: itemId,
            notes: 'Initial opening stock',
            actorName: ctx.fullName,
            skipCursorBump: true,
          });
        }
      }

      // Sync conversion units cleanly
      await tx
        .delete(inventoryItemUnits)
        .where(and(eq(inventoryItemUnits.outletId, d.outletId), eq(inventoryItemUnits.inventoryItemId, itemId)));

      for (const u of d.units) {
        if (u.unitCode.trim().toLowerCase() === d.baseUnitCode.trim().toLowerCase()) continue;
        await tx.insert(inventoryItemUnits).values({
          id: generateUuidV7(),
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          inventoryItemId: itemId,
          unitCode: u.unitCode.trim(),
          factorToBaseTh: u.factorToBaseTh,
          isPurchaseDefault: u.isPurchaseDefault,
          isRecipeDefault: u.isRecipeDefault,
          isCountDefault: u.isCountDefault,
        });
      }

      await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'inventory_version', 'INVENTORY_UPDATED');
      await recordAudit(tx, {
        tenantId: ctx.tenantId,
        outletId: d.outletId,
        actorUserId: ctx.userId,
        actorRole: outlet.title,
        action: d.id ? 'INVENTORY_ITEM_UPDATE' : 'INVENTORY_ITEM_CREATE',
        entityType: 'inventory_items',
        entityId: itemId,
        metadata: { name: d.name, itemClass: d.itemClass },
      });
      return itemId;
    });

    revalidatePath('/inventory/raw-materials');
    revalidatePath('/inventory/low-stock');
    revalidatePath('/inventory/recipes');
    return { ok: true, message: d.id ? 'Raw material updated.' : 'Raw material created.', data: { id } };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to save raw material.' };
  }
}

export async function toggleRawMaterialActiveAction(input: {
  outletId: string;
  id: string;
  isActive: boolean;
}): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(input.outletId, 'web.inventory.manage');
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(inventoryItems)
      .set({ isActive: input.isActive, version: sql`${inventoryItems.version} + 1`, updatedAt: sql`now()` })
      .where(and(eq(inventoryItems.id, input.id), eq(inventoryItems.outletId, input.outletId)));
    await bumpCursorAndNotify(tx, ctx.tenantId, input.outletId, 'inventory_version', 'INVENTORY_UPDATED');
  });
  revalidatePath('/inventory/raw-materials');
  return { ok: true, message: input.isActive ? 'Item restored.' : 'Item archived.' };
}

const quickAdjustSchema = z.object({
  outletId: z.string().uuid(),
  inventoryItemId: z.string().uuid(),
  direction: z.enum(['ADD', 'SUBTRACT']),
  unitCode: z.string().trim().min(1).max(16),
  qty: z.number().positive(),
  reason: z.string().trim().min(2).max(200),
});

export async function quickAdjustStockAction(
  input: z.infer<typeof quickAdjustSchema>,
): Promise<ActionResult> {
  const parsed = quickAdjustSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid stock adjustment.' };
  }
  const d = parsed.data;
  const { ctx } = await requireOutletPermission(d.outletId, 'web.inventory.manage');

  try {
    await withTenantTx(ctx.tenantId, async (tx) => {
      await assertNotPeriodLockedTx(tx, d.outletId);
      const settings = await loadFullInventorySettingsTx(tx, d.outletId);
      const { factorToBaseTh } = await resolveItemUnitFactorTx(tx, d.outletId, d.inventoryItemId, d.unitCode);
      const inputQtyTh = toThousandths(d.qty);
      const baseQtyTh = computeBaseQtyTh(inputQtyTh, factorToBaseTh);
      const delta = d.direction === 'ADD' ? baseQtyTh : -baseQtyTh;

      await postStockMovementTx(tx, {
        tenantId: ctx.tenantId,
        outletId: d.outletId,
        idempotencyKey: `ADJ:${generateUuidV7()}`,
        inventoryItemId: d.inventoryItemId,
        movementType: 'MANUAL_ADJ',
        unitCode: d.unitCode,
        inputQtyTh,
        baseDeltaTh: delta,
        referenceType: 'MANUAL_ADJ',
        notes: d.reason,
        actorName: ctx.fullName,
        enforceNonNegative: settings.config.blockNegativeBackofficeMoves,
      });
    });

    revalidatePath('/inventory/raw-materials');
    revalidatePath('/inventory/low-stock');
    revalidatePath('/inventory/stock-audit');
    return { ok: true, message: 'Stock adjusted.' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Stock adjustment failed.' };
  }
}

const bulkImportSchema = z.object({
  outletId: z.string().uuid(),
  rows: z.array(
    z.object({
      name: z.string().trim().min(1).max(120),
      sku: z.string().trim().max(48).optional(),
      category: z.string().trim().max(60).default('General'),
      storageArea: z.string().trim().max(60).default('Dry Store'),
      itemClass: z.enum(ITEM_CLASSES).default('RAW'),
      baseUnitCode: z.string().trim().min(1).max(16).default('g'),
      reorderLevel: z.number().min(0).default(0),
      parLevel: z.number().min(0).default(0),
      gstPct: z.number().min(0).max(50).default(0),
      hsnCode: z.string().trim().max(16).optional(),
    }),
  ).min(1).max(500),
});

export async function bulkImportRawMaterialsAction(
  input: z.infer<typeof bulkImportSchema>,
): Promise<ActionResult<{ imported: number }>> {
  const parsed = bulkImportSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid CSV rows.' };
  }
  const d = parsed.data;
  const { ctx } = await requireOutletPermission(d.outletId, 'web.inventory.manage');

  let imported = 0;
  await withTenantTx(ctx.tenantId, async (tx) => {
    for (const r of d.rows) {
      await tx
        .insert(inventoryItems)
        .values({
          id: generateUuidV7(),
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          sku: r.sku || null,
          name: r.name,
          category: r.category || 'General',
          storageArea: r.storageArea || 'Dry Store',
          itemClass: r.itemClass,
          baseUnitCode: r.baseUnitCode || 'g',
          reorderLevelTh: toThousandths(r.reorderLevel),
          parLevelTh: toThousandths(r.parLevel),
          gstRateBps: Math.round(r.gstPct * 100),
          hsnCode: r.hsnCode || null,
        })
        .onConflictDoNothing();
      imported += 1;
    }
    await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'inventory_version', 'INVENTORY_UPDATED');
  });

  revalidatePath('/inventory/raw-materials');
  return { ok: true, message: `Imported ${imported} raw material rows.`, data: { imported } };
}

// ---------------------------------------------------------------------------
// 2. Recipes & Production Batches
// ---------------------------------------------------------------------------

const recipeSaveSchema = z.object({
  outletId: z.string().uuid(),
  id: z.string().uuid().optional(),
  targetType: z.enum(['MENU_ITEM', 'VARIATION', 'ADDON_OPTION', 'INVENTORY_ITEM']),
  targetId: z.string().uuid(),
  yieldQty: z.number().positive(),
  yieldUnitCode: z.string().trim().min(1).max(16),
  instructions: z.string().trim().max(2000).default(''),
  lines: z.array(
    z.object({
      inventoryItemId: z.string().uuid(),
      unitCode: z.string().trim().min(1).max(16),
      qty: z.number().positive(),
      yieldLossPct: z.number().min(0).max(90).default(0),
    }),
  ).min(1).max(80),
});

export async function saveRecipeAction(
  input: z.infer<typeof recipeSaveSchema>,
): Promise<ActionResult<{ id: string }>> {
  const parsed = recipeSaveSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid recipe data.' };
  }
  const d = parsed.data;
  const { ctx } = await requireOutletPermission(d.outletId, 'web.inventory.manage');

  try {
    const recipeId = await withTenantTx(ctx.tenantId, async (tx) => {
      const existing = await tx
        .select({ id: recipes.id })
        .from(recipes)
        .where(
          and(
            eq(recipes.outletId, d.outletId),
            eq(recipes.targetType, d.targetType),
            eq(recipes.targetId, d.targetId),
            eq(recipes.isActive, true),
          ),
        )
        .limit(1);

      const rid = d.id ?? existing[0]?.id ?? generateUuidV7();
      if (d.id || existing[0]?.id) {
        await tx
          .update(recipes)
          .set({
            yieldQtyTh: toThousandths(d.yieldQty),
            yieldUnitCode: d.yieldUnitCode,
            instructions: d.instructions,
            version: sql`${recipes.version} + 1`,
            updatedAt: sql`now()`,
          })
          .where(and(eq(recipes.id, rid), eq(recipes.outletId, d.outletId)));
      } else {
        await tx.insert(recipes).values({
          id: rid,
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          targetType: d.targetType,
          targetId: d.targetId,
          yieldQtyTh: toThousandths(d.yieldQty),
          yieldUnitCode: d.yieldUnitCode,
          instructions: d.instructions,
        });
      }

      await tx.delete(recipeLines).where(and(eq(recipeLines.outletId, d.outletId), eq(recipeLines.recipeId, rid)));

      for (const ln of d.lines) {
        if (d.targetType === 'INVENTORY_ITEM' && ln.inventoryItemId === d.targetId) {
          throw new Error('A semi-finished recipe cannot contain itself as an ingredient.');
        }
        const { factorToBaseTh } = await resolveItemUnitFactorTx(tx, d.outletId, ln.inventoryItemId, ln.unitCode);
        const inputQtyTh = toThousandths(ln.qty);
        const baseQtyTh = computeBaseQtyTh(inputQtyTh, factorToBaseTh);
        await tx
          .insert(recipeLines)
          .values({
            recipeId: rid,
            inventoryItemId: ln.inventoryItemId,
            tenantId: ctx.tenantId,
            outletId: d.outletId,
            unitCode: ln.unitCode,
            inputQtyTh,
            baseQtyTh: Math.max(1, baseQtyTh),
            yieldLossBps: Math.round(ln.yieldLossPct * 100),
          })
          .onConflictDoNothing();
      }

      await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'inventory_version', 'INVENTORY_UPDATED');
      return rid;
    });

    revalidatePath('/inventory/recipes');
    return { ok: true, message: 'Recipe saved & synced.', data: { id: recipeId } };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to save recipe.' };
  }
}

export async function deleteRecipeAction(input: { outletId: string; id: string }): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(input.outletId, 'web.inventory.manage');
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .delete(recipes)
      .where(and(eq(recipes.id, input.id), eq(recipes.outletId, input.outletId)));
    await bumpCursorAndNotify(tx, ctx.tenantId, input.outletId, 'inventory_version', 'INVENTORY_UPDATED');
  });
  revalidatePath('/inventory/recipes');
  return { ok: true, message: 'Recipe removed.' };
}

const productionBatchSchema = z.object({
  outletId: z.string().uuid(),
  inventoryItemId: z.string().uuid(),
  outputQty: z.number().positive(),
  outputUnitCode: z.string().trim().min(1).max(16),
  expiryDate: z.string().optional().nullable(),
  notes: z.string().trim().max(400).default(''),
});

export async function createProductionBatchAction(
  input: z.infer<typeof productionBatchSchema>,
): Promise<ActionResult<{ batchNumber: string }>> {
  const parsed = productionBatchSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid production batch.' };
  }
  const d = parsed.data;
  const { ctx } = await requireOutletPermission(d.outletId, 'web.inventory.manage');

  try {
    const batchNumber = await withTenantTx(ctx.tenantId, async (tx) => {
      await assertNotPeriodLockedTx(tx, d.outletId);
      const settings = await loadFullInventorySettingsTx(tx, d.outletId);

      const [rec] = await tx
        .select({ id: recipes.id, yieldQtyTh: recipes.yieldQtyTh })
        .from(recipes)
        .where(
          and(
            eq(recipes.outletId, d.outletId),
            eq(recipes.targetType, 'INVENTORY_ITEM'),
            eq(recipes.targetId, d.inventoryItemId),
            eq(recipes.isActive, true),
          ),
        )
        .limit(1);
      if (!rec) {
        throw new Error('Create a sub-recipe for this semi-finished item before logging a production batch.');
      }

      const rLines = await tx
        .select()
        .from(recipeLines)
        .where(and(eq(recipeLines.outletId, d.outletId), eq(recipeLines.recipeId, rec.id)));
      if (rLines.length === 0) throw new Error('Sub-recipe has no ingredients.');

      const { factorToBaseTh } = await resolveItemUnitFactorTx(tx, d.outletId, d.inventoryItemId, d.outputUnitCode);
      const outputQtyTh = toThousandths(d.outputQty);
      const outputBaseTh = Math.max(1, computeBaseQtyTh(outputQtyTh, factorToBaseTh));
      const scaleRatio = outputBaseTh / Math.max(1, Number(rec.yieldQtyTh));

      const pbId = generateUuidV7();
      const num = await nextInventoryDocNumberTx(tx, ctx.tenantId, d.outletId, 'PB');
      let totalCostMinor = 0;

      await tx.insert(productionBatches).values({
        id: pbId,
        tenantId: ctx.tenantId,
        outletId: d.outletId,
        batchNumber: num,
        inventoryItemId: d.inventoryItemId,
        outputQtyTh,
        outputUnitCode: d.outputUnitCode,
        outputBaseTh,
        expectedOutputBaseTh: outputBaseTh,
        yieldVarianceBps: 0,
        expiryDate: d.expiryDate || null,
        status: 'POSTED',
        totalCostMinor: 0,
        unitCostMp: 0,
        notes: d.notes,
        producedBy: ctx.fullName,
      });

      for (const ln of rLines) {
        const lossMult = 1 - Math.min(9000, Number(ln.yieldLossBps)) / 10_000;
        const scaledBase = Math.max(1, Math.round((Number(ln.baseQtyTh) * scaleRatio) / (lossMult || 1)));
        const posted = await postStockMovementTx(tx, {
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          idempotencyKey: `PB:${pbId}:IN:${ln.inventoryItemId}`,
          inventoryItemId: ln.inventoryItemId,
          movementType: 'PRODUCTION_CONSUME',
          unitCode: ln.unitCode,
          inputQtyTh: Math.max(1, Math.round(Number(ln.inputQtyTh) * scaleRatio)),
          baseDeltaTh: -scaledBase,
          referenceType: 'PRODUCTION_BATCH',
          referenceId: pbId,
          notes: `Consumed in ${num}`,
          actorName: ctx.fullName,
          enforceNonNegative: settings.config.blockNegativeBackofficeMoves,
          skipCursorBump: true,
        });
        totalCostMinor += posted.totalCostMinor;
        await tx.insert(productionBatchInputs).values({
          id: generateUuidV7(),
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          productionBatchId: pbId,
          inventoryItemId: ln.inventoryItemId,
          baseQtyTh: scaledBase,
          costMinor: posted.totalCostMinor,
        });
      }

      const unitCostMp = Math.round((totalCostMinor * 1_000_000) / outputBaseTh);
      await tx
        .update(productionBatches)
        .set({ totalCostMinor, unitCostMp })
        .where(eq(productionBatches.id, pbId));

      await postStockMovementTx(tx, {
        tenantId: ctx.tenantId,
        outletId: d.outletId,
        idempotencyKey: `PB:${pbId}:OUT`,
        inventoryItemId: d.inventoryItemId,
        movementType: 'PRODUCTION_OUTPUT',
        unitCode: d.outputUnitCode,
        inputQtyTh: outputQtyTh,
        baseDeltaTh: outputBaseTh,
        unitCostMp,
        updateCost: true,
        newBatch: {
          batchCode: num,
          expiryDate: d.expiryDate || null,
          sourceType: 'PRODUCTION',
          sourceId: pbId,
        },
        referenceType: 'PRODUCTION_BATCH',
        referenceId: pbId,
        notes: `Produced batch ${num}`,
        actorName: ctx.fullName,
        skipCursorBump: true,
      });

      await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'inventory_version', 'INVENTORY_UPDATED');
      return num;
    });

    revalidatePath('/inventory/recipes');
    revalidatePath('/inventory/raw-materials');
    return { ok: true, message: `Production batch ${batchNumber} posted.`, data: { batchNumber } };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Production batch failed.' };
  }
}

// ---------------------------------------------------------------------------
// 3. Stock Conversions (Bulk <-> Consumption Repack & Yield Process)
// ---------------------------------------------------------------------------

const conversionSchema = z.object({
  outletId: z.string().uuid(),
  conversionType: z.enum(['UNIT_REPACK', 'YIELD_PROCESS']),
  notes: z.string().trim().max(400).default(''),
  inputs: z.array(
    z.object({
      inventoryItemId: z.string().uuid(),
      unitCode: z.string().trim().min(1).max(16),
      qty: z.number().positive(),
    }),
  ).min(1).max(20),
  outputs: z.array(
    z.object({
      inventoryItemId: z.string().uuid(),
      unitCode: z.string().trim().min(1).max(16),
      qty: z.number().positive(),
      costSharePct: z.number().min(0).max(100).default(100),
      expiryDate: z.string().optional().nullable(),
    }),
  ).min(1).max(20),
});

export async function createStockConversionAction(
  input: z.infer<typeof conversionSchema>,
): Promise<ActionResult<{ conversionNumber: string }>> {
  const parsed = conversionSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid conversion data.' };
  }
  const d = parsed.data;
  const { ctx } = await requireOutletPermission(d.outletId, 'web.inventory.manage');

  try {
    const conversionNumber = await withTenantTx(ctx.tenantId, async (tx) => {
      await assertNotPeriodLockedTx(tx, d.outletId);
      const settings = await loadFullInventorySettingsTx(tx, d.outletId);

      const convId = generateUuidV7();
      const num = await nextInventoryDocNumberTx(tx, ctx.tenantId, d.outletId, 'CONV');

      await tx.insert(stockConversions).values({
        id: convId,
        tenantId: ctx.tenantId,
        outletId: d.outletId,
        conversionNumber: num,
        conversionType: d.conversionType,
        notes: d.notes,
        createdBy: ctx.fullName,
      });

      let totalInputCostMinor = 0;
      let totalInputBase = 0;
      for (const [idx, ln] of d.inputs.entries()) {
        const { factorToBaseTh } = await resolveItemUnitFactorTx(tx, d.outletId, ln.inventoryItemId, ln.unitCode);
        const inputQtyTh = toThousandths(ln.qty);
        const baseQtyTh = Math.max(1, computeBaseQtyTh(inputQtyTh, factorToBaseTh));
        const res = await postStockMovementTx(tx, {
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          idempotencyKey: `CONV:${convId}:IN:${idx}`,
          inventoryItemId: ln.inventoryItemId,
          movementType: 'CONVERSION_OUT',
          unitCode: ln.unitCode,
          inputQtyTh,
          baseDeltaTh: -baseQtyTh,
          referenceType: 'CONVERSION',
          referenceId: convId,
          notes: `Conversion ${num} input`,
          actorName: ctx.fullName,
          enforceNonNegative: settings.config.blockNegativeBackofficeMoves,
          skipCursorBump: true,
        });
        totalInputCostMinor += res.totalCostMinor;
        totalInputBase += baseQtyTh;
        await tx.insert(stockConversionLines).values({
          id: generateUuidV7(),
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          conversionId: convId,
          direction: 'INPUT',
          inventoryItemId: ln.inventoryItemId,
          unitCode: ln.unitCode,
          inputQtyTh,
          baseQtyTh,
          costShareBps: 10_000,
          allocatedCostMinor: res.totalCostMinor,
          unitCostMp: res.unitCostMp,
          batchId: res.batchId,
        });
      }

      const shareSum = d.outputs.reduce((s, o) => s + o.costSharePct, 0) || 100;
      let totalOutputBase = 0;
      let allocatedSoFar = 0;
      for (const [idx, ln] of d.outputs.entries()) {
        const { factorToBaseTh } = await resolveItemUnitFactorTx(tx, d.outletId, ln.inventoryItemId, ln.unitCode);
        const inputQtyTh = toThousandths(ln.qty);
        const baseQtyTh = Math.max(1, computeBaseQtyTh(inputQtyTh, factorToBaseTh));
        const isLast = idx === d.outputs.length - 1;
        const shareRatio = ln.costSharePct / shareSum;
        const allocCostMinor = isLast
          ? Math.max(0, totalInputCostMinor - allocatedSoFar)
          : Math.round(totalInputCostMinor * shareRatio);
        allocatedSoFar += allocCostMinor;
        const unitCostMp = Math.round((allocCostMinor * 1_000_000) / baseQtyTh);
        totalOutputBase += baseQtyTh;

        const res = await postStockMovementTx(tx, {
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          idempotencyKey: `CONV:${convId}:OUT:${idx}`,
          inventoryItemId: ln.inventoryItemId,
          movementType: 'CONVERSION_IN',
          unitCode: ln.unitCode,
          inputQtyTh,
          baseDeltaTh: baseQtyTh,
          unitCostMp,
          updateCost: true,
          newBatch: {
            batchCode: `${num}-${idx + 1}`,
            expiryDate: ln.expiryDate || null,
            sourceType: 'CONVERSION',
            sourceId: convId,
          },
          referenceType: 'CONVERSION',
          referenceId: convId,
          notes: `Conversion ${num} output`,
          actorName: ctx.fullName,
          skipCursorBump: true,
        });

        await tx.insert(stockConversionLines).values({
          id: generateUuidV7(),
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          conversionId: convId,
          direction: 'OUTPUT',
          inventoryItemId: ln.inventoryItemId,
          unitCode: ln.unitCode,
          inputQtyTh,
          baseQtyTh,
          costShareBps: Math.round(shareRatio * 10_000),
          allocatedCostMinor: allocCostMinor,
          unitCostMp,
          batchId: res.batchId,
          expiryDate: ln.expiryDate || null,
        });
      }

      const yieldLossBps =
        totalInputBase > 0 && totalOutputBase < totalInputBase
          ? Math.round(((totalInputBase - totalOutputBase) * 10_000) / totalInputBase)
          : 0;

      await tx
        .update(stockConversions)
        .set({ totalInputCostMinor, yieldLossBps })
        .where(eq(stockConversions.id, convId));

      await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'inventory_version', 'INVENTORY_UPDATED');
      return num;
    });

    revalidatePath('/inventory/conversions');
    revalidatePath('/inventory/raw-materials');
    return { ok: true, message: `Conversion ${conversionNumber} posted.`, data: { conversionNumber } };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Conversion failed.' };
  }
}

// ---------------------------------------------------------------------------
// 4. Wastage & Staff Meal Entry
// ---------------------------------------------------------------------------

const wastageSchema = z.object({
  outletId: z.string().uuid(),
  inventoryItemId: z.string().uuid(),
  unitCode: z.string().trim().min(1).max(16),
  qty: z.number().positive(),
  wastageType: z.enum(WASTAGE_TYPES).default('SPOILAGE'),
  reason: z.string().trim().max(200).default(''),
  batchId: z.string().uuid().nullable().optional(),
  notes: z.string().trim().max(400).default(''),
});

export async function createWastageAction(
  input: z.infer<typeof wastageSchema>,
): Promise<ActionResult> {
  const parsed = wastageSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid wastage entry.' };
  }
  const d = parsed.data;
  const { ctx } = await requireOutletPermission(d.outletId, 'web.inventory.manage');

  try {
    const status = await withTenantTx(ctx.tenantId, async (tx) => {
      await assertNotPeriodLockedTx(tx, d.outletId);
      const settings = await loadFullInventorySettingsTx(tx, d.outletId);
      if (settings.config.requireWastageReason && !d.reason.trim()) {
        throw new Error('Wastage reason is required by Inventory Settings.');
      }

      const [item] = await tx
        .select({ avgUnitCostMp: inventoryItems.avgUnitCostMp })
        .from(inventoryItems)
        .where(and(eq(inventoryItems.id, d.inventoryItemId), eq(inventoryItems.outletId, d.outletId)))
        .limit(1);
      if (!item) throw new Error('Inventory item not found.');

      const { factorToBaseTh } = await resolveItemUnitFactorTx(tx, d.outletId, d.inventoryItemId, d.unitCode);
      const inputQtyTh = toThousandths(d.qty);
      const baseQtyTh = Math.max(1, computeBaseQtyTh(inputQtyTh, factorToBaseTh));
      const estCostMinor = Math.round((baseQtyTh * Number(item.avgUnitCostMp)) / 1_000_000);
      const threshold = settings.config.requireWastageApprovalAboveMinor;
      const needsApproval = threshold > 0 && estCostMinor > threshold;
      const wId = generateUuidV7();

      await tx.insert(wastageLogs).values({
        id: wId,
        tenantId: ctx.tenantId,
        outletId: d.outletId,
        inventoryItemId: d.inventoryItemId,
        unitCode: d.unitCode,
        inputQtyTh,
        baseQtyTh,
        wastageType: d.wastageType,
        reason: d.reason.trim() || d.wastageType,
        batchId: d.batchId || null,
        approvalStatus: needsApproval ? 'PENDING_APPROVAL' : 'POSTED',
        costMinor: estCostMinor,
        notes: d.notes,
        actorName: ctx.fullName,
      });

      if (!needsApproval) {
        await postStockMovementTx(tx, {
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          idempotencyKey: `WST:${wId}`,
          inventoryItemId: d.inventoryItemId,
          movementType: d.wastageType === 'STAFF_MEAL' ? 'STAFF_MEAL' : 'WASTAGE',
          unitCode: d.unitCode,
          inputQtyTh,
          baseDeltaTh: -baseQtyTh,
          batchId: d.batchId || null,
          referenceType: 'WASTAGE',
          referenceId: wId,
          notes: d.reason || d.wastageType,
          actorName: ctx.fullName,
          enforceNonNegative: settings.config.blockNegativeBackofficeMoves,
        });
      }

      return needsApproval ? 'PENDING_APPROVAL' : 'POSTED';
    });

    revalidatePath('/inventory/wastage');
    revalidatePath('/inventory/raw-materials');
    return {
      ok: true,
      message: status === 'PENDING_APPROVAL'
        ? 'Wastage submitted for manager approval.'
        : 'Wastage recorded & stock deducted.',
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to log wastage.' };
  }
}

export async function reviewWastageAction(input: {
  outletId: string;
  id: string;
  decision: 'APPROVE' | 'REJECT';
}): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(input.outletId, 'web.inventory.manage');
  try {
    await withTenantTx(ctx.tenantId, async (tx) => {
      await assertNotPeriodLockedTx(tx, input.outletId);
      const settings = await loadFullInventorySettingsTx(tx, input.outletId);
      const [row] = await tx
        .select()
        .from(wastageLogs)
        .where(and(eq(wastageLogs.id, input.id), eq(wastageLogs.outletId, input.outletId)))
        .for('update')
        .limit(1);
      if (!row || row.approvalStatus !== 'PENDING_APPROVAL') {
        throw new Error('Wastage record is not pending approval.');
      }

      if (input.decision === 'REJECT') {
        const [rej] = await tx
          .update(wastageLogs)
          .set({ approvalStatus: 'REJECTED', approvedBy: ctx.fullName })
          .where(and(eq(wastageLogs.id, row.id), eq(wastageLogs.approvalStatus, 'PENDING_APPROVAL')))
          .returning({ id: wastageLogs.id });
        if (!rej) throw new Error('Wastage record was already reviewed.');
        return;
      }

      const [app] = await tx
        .update(wastageLogs)
        .set({ approvalStatus: 'POSTED', approvedBy: ctx.fullName })
        .where(and(eq(wastageLogs.id, row.id), eq(wastageLogs.approvalStatus, 'PENDING_APPROVAL')))
        .returning({ id: wastageLogs.id });
      if (!app) throw new Error('Wastage record was already reviewed.');

      if (row.inventoryItemId) {
        await postStockMovementTx(tx, {
          tenantId: ctx.tenantId,
          outletId: input.outletId,
          idempotencyKey: `WST:${row.id}`,
          inventoryItemId: row.inventoryItemId,
          movementType: row.wastageType === 'STAFF_MEAL' ? 'STAFF_MEAL' : 'WASTAGE',
          unitCode: row.unitCode,
          inputQtyTh: Number(row.inputQtyTh),
          baseDeltaTh: -Number(row.baseQtyTh),
          batchId: row.batchId,
          referenceType: 'WASTAGE',
          referenceId: row.id,
          notes: row.reason,
          actorName: ctx.fullName,
          enforceNonNegative: settings.config.blockNegativeBackofficeMoves,
        });
      }
    });
    revalidatePath('/inventory/wastage');
    revalidatePath('/inventory/raw-materials');
    return { ok: true, message: input.decision === 'APPROVE' ? 'Wastage approved & posted.' : 'Wastage rejected.' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Review failed.' };
  }
}

// ---------------------------------------------------------------------------
// 5. Opening / Closing Stock & Physical Stock Audit
// ---------------------------------------------------------------------------

const createCountSchema = z.object({
  outletId: z.string().uuid(),
  countType: z.enum(['OPENING', 'CLOSING', 'PHYSICAL_AUDIT', 'CYCLE']),
  countScope: z.enum(['FULL', 'AREA', 'CYCLE']).default('FULL'),
  storageArea: z.string().trim().max(60).optional().nullable(),
  notes: z.string().trim().max(400).default(''),
});

export async function createStockCountAction(
  input: z.infer<typeof createCountSchema>,
): Promise<ActionResult<{ id: string; countNumber: string }>> {
  const parsed = createCountSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid stock count.' };
  }
  const d = parsed.data;
  const { ctx } = await requireOutletPermission(d.outletId, 'web.inventory.manage');

  try {
    const res = await withTenantTx(ctx.tenantId, async (tx) => {
      await assertNotPeriodLockedTx(tx, d.outletId);
      const settings = await loadFullInventorySettingsTx(tx, d.outletId);
      const scId = generateUuidV7();
      const countNumber = await nextInventoryDocNumberTx(tx, ctx.tenantId, d.outletId, 'SC');

      await tx.insert(stockCounts).values({
        id: scId,
        tenantId: ctx.tenantId,
        outletId: d.outletId,
        countNumber,
        countType: d.countType,
        countScope: d.countScope,
        storageArea: d.storageArea || null,
        isBlind: d.countType === 'OPENING' ? false : settings.inventoryBlindCount,
        status: 'DRAFT',
        notes: d.notes,
        countedBy: ctx.fullName,
      });

      const items = await tx
        .select({
          id: inventoryItems.id,
          baseUnitCode: inventoryItems.baseUnitCode,
          currentStockTh: inventoryItems.currentStockTh,
        })
        .from(inventoryItems)
        .where(
          and(
            eq(inventoryItems.outletId, d.outletId),
            eq(inventoryItems.isActive, true),
            d.countScope === 'AREA' && d.storageArea
              ? eq(inventoryItems.storageArea, d.storageArea)
              : undefined,
          ),
        );

      const areaBalMap = new Map<string, number>();
      if (d.countScope === 'AREA' && d.storageArea) {
        const balRows = await tx
          .select({
            inventoryItemId: stockAreaBalances.inventoryItemId,
            qtyTh: stockAreaBalances.qtyTh,
          })
          .from(stockAreaBalances)
          .where(
            and(
              eq(stockAreaBalances.outletId, d.outletId),
              eq(stockAreaBalances.storageArea, d.storageArea),
            ),
          );
        for (const b of balRows) {
          areaBalMap.set(b.inventoryItemId, Number(b.qtyTh));
        }
      }

      for (const it of items) {
        const sysQtyTh =
          d.countScope === 'AREA' && d.storageArea
            ? areaBalMap.get(it.id) ?? 0
            : Number(it.currentStockTh);
        await tx.insert(stockCountItems).values({
          id: generateUuidV7(),
          tenantId: ctx.tenantId,
          outletId: d.outletId,
          stockCountId: scId,
          inventoryItemId: it.id,
          unitCode: it.baseUnitCode,
          inputCountedQtyTh: sysQtyTh,
          systemQtyTh: sysQtyTh,
          countedQtyTh: sysQtyTh,
          varianceQtyTh: 0,
          varianceCostMinor: 0,
        });
      }

      return { id: scId, countNumber };
    });

    revalidatePath('/inventory/stock-audit');
    return { ok: true, message: `Audit draft ${res.countNumber} created.`, data: res };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to create audit.' };
  }
}

const postCountSchema = z.object({
  outletId: z.string().uuid(),
  stockCountId: z.string().uuid(),
  lines: z.array(
    z.object({
      id: z.string().uuid(),
      countedQty: z.number().min(0),
    }),
  ).min(1),
});

export async function postStockCountAction(
  input: z.infer<typeof postCountSchema>,
): Promise<ActionResult> {
  const parsed = postCountSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid audit lines.' };
  }
  const d = parsed.data;
  const { ctx } = await requireOutletPermission(d.outletId, 'web.inventory.manage');

  try {
    await withTenantTx(ctx.tenantId, async (tx) => {
      await assertNotPeriodLockedTx(tx, d.outletId);
      const [hdr] = await tx
        .select()
        .from(stockCounts)
        .where(and(eq(stockCounts.id, d.stockCountId), eq(stockCounts.outletId, d.outletId)))
        .for('update')
        .limit(1);
      if (!hdr || hdr.status === 'POSTED' || hdr.status === 'VOIDED') {
        throw new Error('Stock count is already posted or voided.');
      }

      const existingLines = await tx
        .select()
        .from(stockCountItems)
        .where(and(eq(stockCountItems.outletId, d.outletId), eq(stockCountItems.stockCountId, hdr.id)));
      const itemIds = existingLines.map((l) => l.inventoryItemId);
      const itemRows = itemIds.length
        ? await tx
            .select({
              id: inventoryItems.id,
              currentStockTh: inventoryItems.currentStockTh,
              avgUnitCostMp: inventoryItems.avgUnitCostMp,
              baseUnitCode: inventoryItems.baseUnitCode,
            })
            .from(inventoryItems)
            .where(and(eq(inventoryItems.outletId, d.outletId), inArray(inventoryItems.id, itemIds)))
        : [];
      const itemMap = new Map(itemRows.map((i) => [i.id, i]));
      const inputMap = new Map(d.lines.map((l) => [l.id, l.countedQty]));

      const isAreaScoped = hdr.countScope === 'AREA' && Boolean(hdr.storageArea);
      const areaBalMap = new Map<string, number>();
      if (isAreaScoped && itemIds.length > 0 && hdr.storageArea) {
        const balRows = await tx
          .select({
            inventoryItemId: stockAreaBalances.inventoryItemId,
            qtyTh: stockAreaBalances.qtyTh,
          })
          .from(stockAreaBalances)
          .where(
            and(
              eq(stockAreaBalances.outletId, d.outletId),
              eq(stockAreaBalances.storageArea, hdr.storageArea),
              inArray(stockAreaBalances.inventoryItemId, itemIds),
            ),
          );
        for (const b of balRows) {
          areaBalMap.set(b.inventoryItemId, Number(b.qtyTh));
        }
      }

      let totalVarCost = 0;
      let totalUnexpCost = 0;

      for (const ln of existingLines) {
        const rawQty = inputMap.get(ln.id);
        if (rawQty === undefined) continue;
        const item = itemMap.get(ln.inventoryItemId);
        if (!item) continue;

        const countedQtyTh = toThousandths(rawQty);
        const sysTh = isAreaScoped
          ? areaBalMap.get(ln.inventoryItemId) ?? 0
          : Number(item.currentStockTh);
        const stats = computeAuditRowVariance({
          systemQtyTh: sysTh,
          countedQtyTh,
          theoreticalUsageTh: Number(ln.theoreticalUsageTh),
          loggedWastageTh: Number(ln.loggedWastageTh),
          avgUnitCostMp: Number(item.avgUnitCostMp),
        });

        await tx
          .update(stockCountItems)
          .set({
            systemQtyTh: sysTh,
            inputCountedQtyTh: countedQtyTh,
            countedQtyTh,
            varianceQtyTh: stats.varianceQtyTh,
            varianceCostMinor: stats.varianceCostMinor,
            unexplainedVarianceTh: stats.unexplainedVarianceTh,
            unexplainedVarianceMinor: stats.unexplainedVarianceMinor,
          })
          .where(eq(stockCountItems.id, ln.id));

        totalVarCost += stats.varianceCostMinor;
        totalUnexpCost += stats.unexplainedVarianceMinor;

        if (stats.varianceQtyTh !== 0) {
          await postStockMovementTx(tx, {
            tenantId: ctx.tenantId,
            outletId: d.outletId,
            idempotencyKey: `SC:${hdr.id}:${ln.inventoryItemId}`,
            inventoryItemId: ln.inventoryItemId,
            movementType: hdr.countType === 'OPENING' ? 'OPENING' : 'COUNT_VARIANCE',
            unitCode: item.baseUnitCode,
            inputQtyTh: Math.abs(stats.varianceQtyTh),
            baseDeltaTh: stats.varianceQtyTh,
            storageArea: isAreaScoped ? hdr.storageArea : null,
            newBatch:
              hdr.countType === 'OPENING' && stats.varianceQtyTh > 0
                ? {
                    batchCode: `${hdr.countNumber}-${ln.inventoryItemId.slice(-6)}`,
                    sourceType: 'OPENING',
                    sourceId: hdr.id,
                  }
                : undefined,
            referenceType: 'STOCK_COUNT',
            referenceId: hdr.id,
            notes: `${hdr.countType} ${hdr.countNumber}`,
            actorName: ctx.fullName,
            skipCursorBump: true,
          });
        }
      }

      await tx
        .update(stockCounts)
        .set({
          status: 'POSTED',
          varianceCostMinor: totalVarCost,
          unexplainedVarianceMinor: totalUnexpCost,
          approvedBy: ctx.fullName,
          postedAt: sql`now()`,
          lockedAt: hdr.countType === 'CLOSING' ? sql`now()` : null,
        })
        .where(eq(stockCounts.id, hdr.id));

      await bumpCursorAndNotify(tx, ctx.tenantId, d.outletId, 'inventory_version', 'INVENTORY_UPDATED');
    });

    revalidatePath('/inventory/stock-audit');
    revalidatePath('/inventory/raw-materials');
    return { ok: true, message: 'Stock count posted and variances adjusted.' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to post stock count.' };
  }
}

export async function voidStockCountAction(input: { outletId: string; id: string }): Promise<ActionResult> {
  const { ctx } = await requireOutletPermission(input.outletId, 'web.inventory.manage');
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(stockCounts)
      .set({ status: 'VOIDED' })
      .where(
        and(
          eq(stockCounts.id, input.id),
          eq(stockCounts.outletId, input.outletId),
          eq(stockCounts.status, 'DRAFT'),
        ),
      );
  });
  revalidatePath('/inventory/stock-audit');
  return { ok: true, message: 'Audit draft voided.' };
}
