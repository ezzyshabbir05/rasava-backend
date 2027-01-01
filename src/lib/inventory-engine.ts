import { and, eq, inArray, sql } from 'drizzle-orm';
import type { DbOrTx } from '@/db';
import {
  inventoryItems,
  inventoryItemUnits,
  outlets,
  outletSettings,
  recipeLines,
  recipes,
  stockAreaBalances,
  stockBatches,
  stockLedger,
} from '@/db/schema';
import { bumpCursorAndNotify } from '@/db/rls';
import {
  autoRestoreDishesForItemTx,
  consumeFefoBatchesTx,
  restoreBatchQtyTx,
} from '@/lib/station/inventory-batches';
import {
  computeCostMinorFromBase,
  computeWeightedAvgCostMp,
  currentIndianFiscalYear,
  isDatePeriodLocked,
  renderInventoryDocNumber,
  resolveInventoryConfig,
  type FullInventorySettingsView,
  type InventoryDocType,
  type OwnershipType,
} from '@/lib/inventory-settings';
import { generateUuidV7 } from '@/lib/station/crypto';

export async function loadFullInventorySettingsTx(
  tx: DbOrTx,
  outletId: string,
): Promise<FullInventorySettingsView> {
  const [row] = await tx
    .select({
      ownershipType: outlets.ownershipType,
      inventoryMode: outletSettings.inventoryMode,
      inventoryDeductionMode: outletSettings.inventoryDeductionMode,
      autoUnavailableOnZeroStock: outletSettings.autoUnavailableOnZeroStock,
      inventoryAllowNegativeStock: outletSettings.inventoryAllowNegativeStock,
      inventoryBlindCount: outletSettings.inventoryBlindCount,
      inventoryDefaultStorageAreas: outletSettings.inventoryDefaultStorageAreas,
      priceAlertThresholdBps: outletSettings.priceAlertThresholdBps,
      inventoryConfig: outletSettings.inventoryConfig,
    })
    .from(outlets)
    .innerJoin(outletSettings, eq(outletSettings.outletId, outlets.id))
    .where(eq(outlets.id, outletId))
    .limit(1);

  const areasRaw = row?.inventoryDefaultStorageAreas;
  const areas = Array.isArray(areasRaw)
    ? areasRaw.map((x) => String(x).trim()).filter(Boolean)
    : ['Dry Store', 'Walk-in Cooler', 'Freezer', 'Kitchen Line', 'Bar', 'Packaging'];

  return {
    outletId,
    ownershipType: (row?.ownershipType ?? 'INDEPENDENT') as OwnershipType,
    inventoryMode: (row?.inventoryMode ?? 'DISABLED') as FullInventorySettingsView['inventoryMode'],
    inventoryDeductionMode: (row?.inventoryDeductionMode ?? 'ON_SALE_ASYNC') as FullInventorySettingsView['inventoryDeductionMode'],
    autoUnavailableOnZeroStock: Boolean(row?.autoUnavailableOnZeroStock ?? false),
    inventoryAllowNegativeStock: Boolean(row?.inventoryAllowNegativeStock ?? true),
    inventoryBlindCount: Boolean(row?.inventoryBlindCount ?? true),
    inventoryDefaultStorageAreas: areas,
    priceAlertThresholdBps: Number(row?.priceAlertThresholdBps ?? 1000),
    config: resolveInventoryConfig(row?.inventoryConfig),
  };
}

export async function assertNotPeriodLockedTx(
  tx: DbOrTx,
  outletId: string,
  txDate: Date | string = new Date(),
): Promise<void> {
  const settings = await loadFullInventorySettingsTx(tx, outletId);
  if (isDatePeriodLocked(settings.config.freezeTransactionsBeforeDate, txDate)) {
    throw new Error(
      `Inventory period is locked before ${settings.config.freezeTransactionsBeforeDate}. Unlock in Inventory Settings to post backdated entries.`,
    );
  }
}

export async function nextInventoryDocNumberTx(
  tx: DbOrTx,
  tenantId: string,
  outletId: string,
  docType: InventoryDocType,
  templateOverride?: string,
): Promise<string> {
  const fy = currentIndianFiscalYear();
  const res = await tx.execute<{ last_seq: string }>(sql`
    INSERT INTO outlet_doc_sequences (tenant_id, outlet_id, doc_type, fiscal_year, last_seq)
    VALUES (${tenantId}::uuid, ${outletId}::uuid, ${docType}, ${fy}, 1)
    ON CONFLICT (doc_type, fiscal_year, outlet_id) DO UPDATE
      SET last_seq = outlet_doc_sequences.last_seq + 1
    RETURNING last_seq::text AS last_seq
  `);
  const firstRow = (res as { rows?: Array<{ last_seq?: string }> }).rows?.[0];
  const seq = Number(firstRow?.last_seq ?? 1);
  let template = templateOverride;
  if (!template) {
    const settings = await loadFullInventorySettingsTx(tx, outletId);
    template = settings.config.docNumberTemplates[docType];
  }
  return renderInventoryDocNumber(template, fy, seq);
}

export async function resolveItemUnitFactorTx(
  tx: DbOrTx,
  outletId: string,
  inventoryItemId: string,
  unitCode: string,
): Promise<{ baseUnitCode: string; factorToBaseTh: number }> {
  const [item] = await tx
    .select({ baseUnitCode: inventoryItems.baseUnitCode })
    .from(inventoryItems)
    .where(and(eq(inventoryItems.id, inventoryItemId), eq(inventoryItems.outletId, outletId)))
    .limit(1);
  if (!item) throw new Error('Inventory item not found.');
  if (unitCode.trim().toLowerCase() === item.baseUnitCode.trim().toLowerCase()) {
    return { baseUnitCode: item.baseUnitCode, factorToBaseTh: 1000 };
  }
  const [u] = await tx
    .select({ factorToBaseTh: inventoryItemUnits.factorToBaseTh })
    .from(inventoryItemUnits)
    .where(
      and(
        eq(inventoryItemUnits.outletId, outletId),
        eq(inventoryItemUnits.inventoryItemId, inventoryItemId),
        sql`lower(${inventoryItemUnits.unitCode}) = lower(${unitCode.trim()})`,
      ),
    )
    .limit(1);
  if (!u) {
    throw new Error(`Unit "${unitCode}" is not configured for this item.`);
  }
  return { baseUnitCode: item.baseUnitCode, factorToBaseTh: Number(u.factorToBaseTh) };
}

export type StockMovementType =
  | 'OPENING'
  | 'GRN'
  | 'DIRECT_PURCHASE'
  | 'PURCHASE_RETURN'
  | 'SALE_DEPLETION'
  | 'REFUND_RESTOCK'
  | 'PRODUCTION_CONSUME'
  | 'PRODUCTION_OUTPUT'
  | 'PRODUCTION_VOID'
  | 'TRANSFER_OUT'
  | 'TRANSFER_IN'
  | 'RM_SALE'
  | 'RM_SALE_RETURN'
  | 'CONVERSION_OUT'
  | 'CONVERSION_IN'
  | 'WASTAGE'
  | 'STAFF_MEAL'
  | 'COUNT_VARIANCE'
  | 'MANUAL_ADJ';

export interface PostStockMovementParams {
  tenantId: string;
  outletId: string;
  idempotencyKey: string;
  inventoryItemId: string;
  movementType: StockMovementType;
  unitCode: string;
  inputQtyTh: number;
  baseDeltaTh: number;
  /** Optional explicit unit cost in micro-paise per base unit (for inbound cost updates). */
  unitCostMp?: number;
  /** Whether inbound movement should update item avg_unit_cost_mp / last_purchase_cost_mp. */
  updateCost?: boolean;
  /** Create a new batch for inbound movement when provided. */
  newBatch?: {
    batchCode: string;
    mfgDate?: string | null;
    expiryDate?: string | null;
    sourceType: 'GRN' | 'PRODUCTION' | 'OPENING' | 'TRANSFER' | 'CONVERSION' | 'RM_SALE_RETURN';
    sourceId?: string | null;
    grnId?: string | null;
  };
  /** Preferred batch ID for outbound FEFO or inbound restore. */
  batchId?: string | null;
  /** Storage area for optional intra-outlet area balance adjustment. */
  storageArea?: string | null;
  referenceType?: string;
  referenceId?: string | null;
  notes?: string;
  actorName?: string;
  enforceNonNegative?: boolean;
  skipCursorBump?: boolean;
}

/**
 * Single authoritative stock-posting function.
 * Posts an idempotent `stock_ledger` entry, updates `inventory_items.current_stock_th`,
 * updates weighted-average/last-purchase cost, adjusts `stock_batches` (FEFO on outbound,
 * create on inbound), maintains `stock_area_balances`, and triggers auto-restore if stock > 0.
 */
export async function postStockMovementTx(
  tx: DbOrTx,
  params: PostStockMovementParams,
): Promise<{ posted: boolean; newStockTh: number; unitCostMp: number; totalCostMinor: number; batchId: string | null }> {
  // Acquire item row lock first so concurrent duplicate idempotency keys serialize cleanly.
  const [item] = await tx
    .select({
      id: inventoryItems.id,
      name: inventoryItems.name,
      currentStockTh: inventoryItems.currentStockTh,
      avgUnitCostMp: inventoryItems.avgUnitCostMp,
      lastPurchaseCostMp: inventoryItems.lastPurchaseCostMp,
      storageArea: inventoryItems.storageArea,
    })
    .from(inventoryItems)
    .where(and(eq(inventoryItems.id, params.inventoryItemId), eq(inventoryItems.outletId, params.outletId)))
    .for('update');

  if (!item) {
    throw new Error('Inventory item not found for stock posting.');
  }

  const existing = await tx
    .select({ id: stockLedger.id })
    .from(stockLedger)
    .where(
      and(
        eq(stockLedger.outletId, params.outletId),
        eq(stockLedger.idempotencyKey, params.idempotencyKey),
      ),
    )
    .limit(1);

  const prevStockTh = Number(item.currentStockTh);
  const prevAvgMp = Number(item.avgUnitCostMp);
  if (existing.length > 0) {
    return {
      posted: false,
      newStockTh: prevStockTh,
      unitCostMp: prevAvgMp,
      totalCostMinor: 0,
      batchId: params.batchId ?? null,
    };
  }

  const delta = Math.round(params.baseDeltaTh);
  const newStockTh = prevStockTh + delta;

  if (delta < 0 && params.enforceNonNegative && newStockTh < 0) {
    throw new Error(
      `Insufficient stock for "${item.name}". Available: ${(prevStockTh / 1000).toFixed(3)}, required: ${(Math.abs(delta) / 1000).toFixed(3)}.`,
    );
  }

  const effectiveUnitCostMp =
    params.unitCostMp !== undefined && params.unitCostMp >= 0
      ? Math.round(params.unitCostMp)
      : prevAvgMp;
  const totalCostMinor = computeCostMinorFromBase(Math.abs(delta), effectiveUnitCostMp);

  let nextAvgMp = prevAvgMp;
  let nextLastMp = Number(item.lastPurchaseCostMp);
  if (delta > 0 && params.updateCost) {
    nextLastMp = effectiveUnitCostMp;
    nextAvgMp = computeWeightedAvgCostMp(prevStockTh, prevAvgMp, delta, effectiveUnitCostMp);
  }

  let ledgerBatchId: string | null = params.batchId ?? null;
  if (delta > 0 && params.newBatch) {
    const bid = generateUuidV7();
    await tx.insert(stockBatches).values({
      id: bid,
      tenantId: params.tenantId,
      outletId: params.outletId,
      inventoryItemId: params.inventoryItemId,
      batchCode: params.newBatch.batchCode,
      mfgDate: params.newBatch.mfgDate || null,
      expiryDate: params.newBatch.expiryDate || null,
      receivedQtyTh: delta,
      remainingQtyTh: delta,
      unitCostMp: effectiveUnitCostMp,
      sourceType: params.newBatch.sourceType,
      sourceId: params.newBatch.sourceId ?? params.referenceId ?? null,
      grnId: params.newBatch.grnId ?? null,
    });
    ledgerBatchId = bid;
  } else if (delta > 0 && params.movementType === 'REFUND_RESTOCK') {
    await restoreBatchQtyTx(tx, params.outletId, params.inventoryItemId, params.batchId ?? null, delta);
  } else if (delta < 0) {
    const consumed = await consumeFefoBatchesTx(
      tx,
      params.outletId,
      params.inventoryItemId,
      Math.abs(delta),
      params.batchId ?? null,
    );
    if (consumed.length > 0 && !ledgerBatchId) {
      ledgerBatchId = consumed[0]![0];
    }
  }

  await tx.insert(stockLedger).values({
    id: generateUuidV7(),
    tenantId: params.tenantId,
    outletId: params.outletId,
    idempotencyKey: params.idempotencyKey,
    inventoryItemId: params.inventoryItemId,
    movementType: params.movementType,
    unitCode: params.unitCode,
    inputQtyTh: Math.round(params.inputQtyTh),
    baseDeltaTh: delta,
    unitCostMp: effectiveUnitCostMp,
    totalCostMinor,
    batchId: ledgerBatchId,
    referenceType: params.referenceType ?? 'BACKOFFICE',
    referenceId: params.referenceId ?? null,
    notes: params.notes ?? '',
    actorName: params.actorName ?? '',
  });

  await tx
    .update(inventoryItems)
    .set({
      currentStockTh: newStockTh,
      avgUnitCostMp: nextAvgMp,
      lastPurchaseCostMp: nextLastMp,
      version: sql`${inventoryItems.version} + 1`,
      updatedAt: sql`now()`,
    })
    .where(eq(inventoryItems.id, params.inventoryItemId));

  const area = (params.storageArea ?? item.storageArea ?? 'General').trim() || 'General';
  await tx.execute(sql`
    INSERT INTO stock_area_balances (tenant_id, outlet_id, inventory_item_id, storage_area, qty_th)
    VALUES (${params.tenantId}::uuid, ${params.outletId}::uuid, ${params.inventoryItemId}::uuid, ${area}, ${delta})
    ON CONFLICT (outlet_id, inventory_item_id, storage_area) DO UPDATE
      SET qty_th = stock_area_balances.qty_th + ${delta}, updated_at = now()
  `);

  if (newStockTh > 0 && prevStockTh <= 0) {
    await autoRestoreDishesForItemTx(tx, params.outletId, params.inventoryItemId, newStockTh);
  }

  if (!params.skipCursorBump) {
    await bumpCursorAndNotify(tx, params.tenantId, params.outletId, 'inventory_version', 'INVENTORY_UPDATED');
  }

  return { posted: true, newStockTh, unitCostMp: effectiveUnitCostMp, totalCostMinor, batchId: ledgerBatchId };
}

export interface RecipeCostBreakdownLine {
  inventoryItemId: string;
  itemName: string;
  itemClass: string;
  unitCode: string;
  baseQtyTh: number;
  yieldLossBps: number;
  effectiveBaseQtyTh: number;
  unitCostMp: number;
  costMinor: number;
  isSubRecipe: boolean;
}

/**
 * Recursive depth-5 cycle-safe recipe cost calculator.
 * Expands `SEMI_FINISHED` items that themselves have an active `INVENTORY_ITEM` recipe.
 */
export async function computeRecipeCostSummaryTx(
  tx: DbOrTx,
  outletId: string,
  recipeId: string,
): Promise<{
  totalCostMinor: number;
  yieldQtyTh: number;
  costPerYieldUnitMinor: number;
  lines: RecipeCostBreakdownLine[];
}> {
  const [rec] = await tx
    .select({
      id: recipes.id,
      yieldQtyTh: recipes.yieldQtyTh,
    })
    .from(recipes)
    .where(and(eq(recipes.id, recipeId), eq(recipes.outletId, outletId)))
    .limit(1);

  if (!rec) {
    return { totalCostMinor: 0, yieldQtyTh: 1000, costPerYieldUnitMinor: 0, lines: [] };
  }

  const allItems = await tx
    .select({
      id: inventoryItems.id,
      name: inventoryItems.name,
      itemClass: inventoryItems.itemClass,
      baseUnitCode: inventoryItems.baseUnitCode,
      avgUnitCostMp: inventoryItems.avgUnitCostMp,
    })
    .from(inventoryItems)
    .where(eq(inventoryItems.outletId, outletId));
  const itemMap = new Map(allItems.map((i) => [i.id, i]));

  const allSubRecipes = await tx
    .select({
      id: recipes.id,
      targetId: recipes.targetId,
      yieldQtyTh: recipes.yieldQtyTh,
    })
    .from(recipes)
    .where(
      and(
        eq(recipes.outletId, outletId),
        eq(recipes.targetType, 'INVENTORY_ITEM'),
        eq(recipes.isActive, true),
      ),
    );
  const subRecipeByItem = new Map(allSubRecipes.map((r) => [r.targetId, r]));

  const allLines = await tx
    .select({
      recipeId: recipeLines.recipeId,
      inventoryItemId: recipeLines.inventoryItemId,
      unitCode: recipeLines.unitCode,
      baseQtyTh: recipeLines.baseQtyTh,
      yieldLossBps: recipeLines.yieldLossBps,
    })
    .from(recipeLines)
    .where(eq(recipeLines.outletId, outletId));
  const linesByRecipe = new Map<string, typeof allLines>();
  for (const l of allLines) {
    const arr = linesByRecipe.get(l.recipeId) ?? [];
    arr.push(l);
    linesByRecipe.set(l.recipeId, arr);
  }

  function expandRecipeCost(rid: string, depth: number, visited: Set<string>): number {
    if (depth > 5 || visited.has(rid)) return 0;
    const nextVisited = new Set(visited);
    nextVisited.add(rid);
    const rLines = linesByRecipe.get(rid) ?? [];
    let sum = 0;
    for (const ln of rLines) {
      const it = itemMap.get(ln.inventoryItemId);
      if (!it) continue;
      const lossMult = 1 - Math.min(9000, Number(ln.yieldLossBps)) / 10_000;
      const effQtyTh = lossMult > 0 ? Math.round(Number(ln.baseQtyTh) / lossMult) : Number(ln.baseQtyTh);
      const sub = subRecipeByItem.get(ln.inventoryItemId);
      if (sub && depth < 5 && Number(sub.yieldQtyTh) > 0 && Number(it.avgUnitCostMp) <= 0) {
        const subTotal = expandRecipeCost(sub.id, depth + 1, nextVisited);
        sum += Math.round((subTotal * effQtyTh) / Number(sub.yieldQtyTh));
      } else {
        sum += computeCostMinorFromBase(effQtyTh, Number(it.avgUnitCostMp));
      }
    }
    return sum;
  }

  const rootLines = linesByRecipe.get(recipeId) ?? [];
  let totalCostMinor = 0;
  const breakdown: RecipeCostBreakdownLine[] = [];

  for (const ln of rootLines) {
    const it = itemMap.get(ln.inventoryItemId);
    if (!it) continue;
    const lossMult = 1 - Math.min(9000, Number(ln.yieldLossBps)) / 10_000;
    const effQtyTh = lossMult > 0 ? Math.round(Number(ln.baseQtyTh) / lossMult) : Number(ln.baseQtyTh);
    const sub = subRecipeByItem.get(ln.inventoryItemId);
    let costMinor = computeCostMinorFromBase(effQtyTh, Number(it.avgUnitCostMp));
    if (sub && Number(sub.yieldQtyTh) > 0 && costMinor === 0) {
      const subTotal = expandRecipeCost(sub.id, 1, new Set([recipeId]));
      costMinor = Math.round((subTotal * effQtyTh) / Number(sub.yieldQtyTh));
    }
    totalCostMinor += costMinor;
    breakdown.push({
      inventoryItemId: ln.inventoryItemId,
      itemName: it.name,
      itemClass: it.itemClass,
      unitCode: it.baseUnitCode,
      baseQtyTh: Number(ln.baseQtyTh),
      yieldLossBps: Number(ln.yieldLossBps),
      effectiveBaseQtyTh: effQtyTh,
      unitCostMp: Number(it.avgUnitCostMp),
      costMinor,
      isSubRecipe: Boolean(sub),
    });
  }

  const yieldQtyTh = Math.max(1, Number(rec.yieldQtyTh));
  const costPerYieldUnitMinor = Math.round((totalCostMinor * 1000) / yieldQtyTh);
  return { totalCostMinor, yieldQtyTh, costPerYieldUnitMinor, lines: breakdown };
}

/**
 * Helper to fetch unit factor map for a set of inventory items in one query.
 */
export async function loadUnitFactorMapTx(
  tx: DbOrTx,
  outletId: string,
  itemIds: string[],
): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (itemIds.length === 0) return map;
  const rows = await tx
    .select({
      inventoryItemId: inventoryItemUnits.inventoryItemId,
      unitCode: inventoryItemUnits.unitCode,
      factorToBaseTh: inventoryItemUnits.factorToBaseTh,
    })
    .from(inventoryItemUnits)
    .where(and(eq(inventoryItemUnits.outletId, outletId), inArray(inventoryItemUnits.inventoryItemId, itemIds)));
  for (const r of rows) {
    map.set(`${r.inventoryItemId}::${r.unitCode.toLowerCase()}`, Number(r.factorToBaseTh));
  }
  return map;
}
