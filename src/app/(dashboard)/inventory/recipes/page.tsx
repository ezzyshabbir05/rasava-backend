import { and, asc, desc, eq } from 'drizzle-orm';
import {
  inventoryItems,
  inventoryItemUnits,
  menuItems,
  productionBatches,
  recipeLines,
  recipes,
} from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { computeRecipeCostSummaryTx } from '@/lib/inventory-engine';
import { PageHeader } from '@/components/shell/page-header';
import { RecipesClient } from './recipes-client';

export const metadata = { title: 'Recipes & Semi-Finished' };

export default async function RecipesPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.inventory.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const invItems = await tx
      .select({
        id: inventoryItems.id,
        name: inventoryItems.name,
        itemClass: inventoryItems.itemClass,
        baseUnitCode: inventoryItems.baseUnitCode,
        avgUnitCostMp: inventoryItems.avgUnitCostMp,
      })
      .from(inventoryItems)
      .where(and(eq(inventoryItems.outletId, outlet.outletId), eq(inventoryItems.isActive, true)))
      .orderBy(asc(inventoryItems.name));

    const units = await tx
      .select({ inventoryItemId: inventoryItemUnits.inventoryItemId, unitCode: inventoryItemUnits.unitCode })
      .from(inventoryItemUnits)
      .where(eq(inventoryItemUnits.outletId, outlet.outletId));

    const dishes = await tx
      .select({ id: menuItems.id, name: menuItems.name, basePriceMinor: menuItems.basePriceMinor })
      .from(menuItems)
      .where(and(eq(menuItems.outletId, outlet.outletId), eq(menuItems.isActive, true)))
      .orderBy(asc(menuItems.name));

    const recRows = await tx
      .select()
      .from(recipes)
      .where(and(eq(recipes.outletId, outlet.outletId), eq(recipes.isActive, true)))
      .orderBy(desc(recipes.updatedAt));

    const lines = await tx
      .select()
      .from(recipeLines)
      .where(eq(recipeLines.outletId, outlet.outletId));

    const costs: Record<string, { totalCostMinor: number; costPerYieldUnitMinor: number }> = {};
    for (const r of recRows) {
      const c = await computeRecipeCostSummaryTx(tx, outlet.outletId, r.id);
      costs[r.id] = { totalCostMinor: c.totalCostMinor, costPerYieldUnitMinor: c.costPerYieldUnitMinor };
    }

    const batches = await tx
      .select()
      .from(productionBatches)
      .where(eq(productionBatches.outletId, outlet.outletId))
      .orderBy(desc(productionBatches.createdAt))
      .limit(100);

    return { invItems, units, dishes, recRows, lines, costs, batches };
  });

  const itemMap = new Map(data.invItems.map((i) => [i.id, i]));
  const dishMap = new Map(data.dishes.map((d) => [d.id, d]));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Recipes & Semi-Finished"
        description="Manage dish BOMs, multi-stage sub-recipes, live food-cost percentages, and kitchen production batches."
      />
      <RecipesClient
        outletId={outlet.outletId}
        invItems={data.invItems.map((i) => ({
          id: i.id,
          name: i.name,
          itemClass: i.itemClass,
          baseUnitCode: i.baseUnitCode,
          units: [i.baseUnitCode, ...data.units.filter((u) => u.inventoryItemId === i.id).map((u) => u.unitCode)],
        }))}
        dishes={data.dishes.map((d) => ({ id: d.id, name: d.name, basePriceMinor: Number(d.basePriceMinor) }))}
        recipes={data.recRows.map((r) => {
          const targetName =
            r.targetType === 'MENU_ITEM'
              ? dishMap.get(r.targetId)?.name ?? 'Dish'
              : itemMap.get(r.targetId)?.name ?? 'Item';
          const sellingPriceMinor = r.targetType === 'MENU_ITEM' ? dishMap.get(r.targetId)?.basePriceMinor ?? 0 : 0;
          const cost = data.costs[r.id] ?? { totalCostMinor: 0, costPerYieldUnitMinor: 0 };
          return {
            id: r.id,
            targetType: r.targetType as 'MENU_ITEM' | 'VARIATION' | 'ADDON_OPTION' | 'INVENTORY_ITEM',
            targetId: r.targetId,
            targetName,
            sellingPriceMinor: Number(sellingPriceMinor),
            yieldQtyTh: Number(r.yieldQtyTh),
            yieldUnitCode: r.yieldUnitCode,
            instructions: r.instructions,
            totalCostMinor: cost.totalCostMinor,
            costPerYieldUnitMinor: cost.costPerYieldUnitMinor,
            lines: data.lines
              .filter((l) => l.recipeId === r.id)
              .map((l) => ({
                inventoryItemId: l.inventoryItemId,
                itemName: itemMap.get(l.inventoryItemId)?.name ?? 'Unknown',
                unitCode: l.unitCode,
                inputQtyTh: Number(l.inputQtyTh),
                yieldLossBps: Number(l.yieldLossBps),
              })),
          };
        })}
        batches={data.batches.map((b) => ({
          id: b.id,
          batchNumber: b.batchNumber,
          itemName: itemMap.get(b.inventoryItemId)?.name ?? 'Item',
          outputQtyTh: Number(b.outputQtyTh),
          outputUnitCode: b.outputUnitCode,
          totalCostMinor: Number(b.totalCostMinor),
          producedBy: b.producedBy,
          createdAt: b.createdAt.toISOString(),
        }))}
      />
    </div>
  );
}
