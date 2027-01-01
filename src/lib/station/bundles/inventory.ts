import { and, eq } from 'drizzle-orm';
import type { DbOrTx } from '@/db';
import {
  inventoryItems,
  inventoryItemUnits,
  outletSettings,
  recipeLines,
  recipes,
} from '@/db/schema';

import { resolveInventoryConfig } from '@/lib/inventory-settings';

export async function loadInventoryBundle(tx: DbOrTx, outletId: string) {
  const [modeRow] = await tx
    .select({
      inventoryMode: outletSettings.inventoryMode,
      inventoryDeductionMode: outletSettings.inventoryDeductionMode,
      inventoryAllowNegativeStock: outletSettings.inventoryAllowNegativeStock,
      inventoryConfig: outletSettings.inventoryConfig,
    })
    .from(outletSettings)
    .where(eq(outletSettings.outletId, outletId))
    .limit(1);

  if ((modeRow?.inventoryMode ?? 'DISABLED') !== 'TRACKED') {
    return null;
  }

  const invCfg = resolveInventoryConfig(modeRow?.inventoryConfig);

  const items = await tx
    .select({
      id: inventoryItems.id,
      name: inventoryItems.name,
      category: inventoryItems.category,
      itemClass: inventoryItems.itemClass,
      baseUnitCode: inventoryItems.baseUnitCode,
      currentStockTh: inventoryItems.currentStockTh,
      reorderLevelTh: inventoryItems.reorderLevelTh,
      avgUnitCostMp: inventoryItems.avgUnitCostMp,
      trackExpiry: inventoryItems.trackExpiry,
      version: inventoryItems.version,
    })
    .from(inventoryItems)
    .where(and(eq(inventoryItems.outletId, outletId), eq(inventoryItems.isActive, true)));

  const units = await tx
    .select({
      inventoryItemId: inventoryItemUnits.inventoryItemId,
      unitCode: inventoryItemUnits.unitCode,
      factorToBaseTh: inventoryItemUnits.factorToBaseTh,
      isPurchaseDefault: inventoryItemUnits.isPurchaseDefault,
      isRecipeDefault: inventoryItemUnits.isRecipeDefault,
      isCountDefault: inventoryItemUnits.isCountDefault,
    })
    .from(inventoryItemUnits)
    .where(eq(inventoryItemUnits.outletId, outletId));

  const recRows = await tx
    .select({
      id: recipes.id,
      targetType: recipes.targetType,
      targetId: recipes.targetId,
      yieldQtyTh: recipes.yieldQtyTh,
      yieldUnitCode: recipes.yieldUnitCode,
      version: recipes.version,
    })
    .from(recipes)
    .where(and(eq(recipes.outletId, outletId), eq(recipes.isActive, true)));

  const lines = await tx
    .select({
      recipeId: recipeLines.recipeId,
      inventoryItemId: recipeLines.inventoryItemId,
      unitCode: recipeLines.unitCode,
      inputQtyTh: recipeLines.inputQtyTh,
      baseQtyTh: recipeLines.baseQtyTh,
      yieldLossBps: recipeLines.yieldLossBps,
    })
    .from(recipeLines)
    .where(eq(recipeLines.outletId, outletId));

  const seen = new Set<string>();
  const inventoryItemsOut = [];
  for (const m of items) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    inventoryItemsOut.push({
      id: m.id,
      name: m.name,
      category: m.category,
      item_class: m.itemClass,
      base_unit_code: m.baseUnitCode,
      cloud_stock_th: Number(m.currentStockTh),
      reorder_level_th: Number(m.reorderLevelTh),
      avg_unit_cost_mp: Number(m.avgUnitCostMp),
      track_expiry: Boolean(m.trackExpiry),
      version: Number(m.version),
    });
  }

  return {
    inventory_settings: {
      deduction_mode: modeRow?.inventoryDeductionMode ?? 'ON_SALE_ASYNC',
      auto_deduct_sub_recipes: invCfg.autoDeductSubRecipes,
      auto_deduct_addon_recipes: invCfg.autoDeductAddonRecipes,
      deduct_on_kot_or_bill: invCfg.deductOnKotOrBill,
      require_wastage_reason: invCfg.requireWastageReason,
      block_expired_batch_usage: invCfg.blockExpiredBatchUsage,
      allow_negative_stock: Boolean(modeRow?.inventoryAllowNegativeStock ?? true),
    },
    inventory_items: inventoryItemsOut,
    inventory_item_units: units.map((u) => ({
      inventory_item_id: u.inventoryItemId,
      unit_code: u.unitCode,
      factor_to_base_th: Number(u.factorToBaseTh),
      is_purchase_default: Boolean(u.isPurchaseDefault),
      is_recipe_default: Boolean(u.isRecipeDefault),
      is_count_default: Boolean(u.isCountDefault),
    })),
    recipes: recRows.map((r) => ({
      id: r.id,
      target_type: r.targetType,
      target_id: r.targetId,
      yield_qty_th: Number(r.yieldQtyTh),
      yield_unit_code: r.yieldUnitCode,
      version: Number(r.version),
    })),
    recipe_lines: lines.map((l) => ({
      recipe_id: l.recipeId,
      inventory_item_id: l.inventoryItemId,
      unit_code: l.unitCode,
      input_qty_th: Number(l.inputQtyTh),
      base_qty_th: Number(l.baseQtyTh),
      yield_loss_bps: Number(l.yieldLossBps),
    })),
  };
}
