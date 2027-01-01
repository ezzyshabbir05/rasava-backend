import { and, asc, desc, eq } from 'drizzle-orm';
import { inventoryItems, inventoryItemUnits, stockLedger, suppliers } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { loadFullInventorySettingsTx } from '@/lib/inventory-engine';
import { PageHeader } from '@/components/shell/page-header';
import { RawMaterialsClient } from './raw-materials-client';

export const metadata = { title: 'Raw Materials' };

export default async function RawMaterialsPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.inventory.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const settings = await loadFullInventorySettingsTx(tx, outlet.outletId);
    const items = await tx
      .select()
      .from(inventoryItems)
      .where(and(eq(inventoryItems.outletId, outlet.outletId), eq(inventoryItems.isActive, true)))
      .orderBy(asc(inventoryItems.category), asc(inventoryItems.name))
      .limit(500);

    const units = await tx
      .select()
      .from(inventoryItemUnits)
      .where(eq(inventoryItemUnits.outletId, outlet.outletId));

    const vendorRows = await tx
      .select({ id: suppliers.id, name: suppliers.name })
      .from(suppliers)
      .where(and(eq(suppliers.tenantId, ctx.tenantId), eq(suppliers.isActive, true)))
      .orderBy(asc(suppliers.name));

    const recentLedger = await tx
      .select({
        id: stockLedger.id,
        inventoryItemId: stockLedger.inventoryItemId,
        movementType: stockLedger.movementType,
        unitCode: stockLedger.unitCode,
        baseDeltaTh: stockLedger.baseDeltaTh,
        totalCostMinor: stockLedger.totalCostMinor,
        notes: stockLedger.notes,
        actorName: stockLedger.actorName,
        createdAt: stockLedger.createdAt,
      })
      .from(stockLedger)
      .where(eq(stockLedger.outletId, outlet.outletId))
      .orderBy(desc(stockLedger.createdAt))
      .limit(120);

    return { settings, items, units, vendors: vendorRows, recentLedger };
  });

  const unitsByItem = new Map<string, Array<{
    unitCode: string;
    factorToBaseTh: number;
    isPurchaseDefault: boolean;
    isRecipeDefault: boolean;
    isCountDefault: boolean;
  }>>();
  for (const u of data.units) {
    const list = unitsByItem.get(u.inventoryItemId) ?? [];
    list.push({
      unitCode: u.unitCode,
      factorToBaseTh: Number(u.factorToBaseTh),
      isPurchaseDefault: u.isPurchaseDefault,
      isRecipeDefault: u.isRecipeDefault,
      isCountDefault: u.isCountDefault,
    });
    unitsByItem.set(u.inventoryItemId, list);
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Raw Materials"
        description="Manage raw ingredients, semi-finished items, multi-unit conversions, par/reorder levels, and quick stock adjustments."
      />
      <RawMaterialsClient
        outletId={outlet.outletId}
        storageAreas={data.settings.inventoryDefaultStorageAreas}
        vendors={data.vendors}
        items={data.items.map((i) => ({
          id: i.id,
          sku: i.sku,
          barcode: i.barcode,
          name: i.name,
          category: i.category,
          department: i.department,
          storageArea: i.storageArea,
          itemClass: i.itemClass as 'RAW' | 'SEMI_FINISHED' | 'PACKAGED' | 'CONSUMABLE',
          baseUnitCode: i.baseUnitCode,
          hsnCode: i.hsnCode,
          gstRateBps: Number(i.gstRateBps),
          prepYieldBps: Number(i.prepYieldBps),
          shelfLifeDays: i.shelfLifeDays,
          trackExpiry: i.trackExpiry,
          minShelfLifeDays: Number(i.minShelfLifeDays),
          preferredSupplierId: i.preferredSupplierId,
          currentStockTh: Number(i.currentStockTh),
          parLevelTh: Number(i.parLevelTh),
          reorderLevelTh: Number(i.reorderLevelTh),
          avgUnitCostMp: Number(i.avgUnitCostMp),
          isSellableRaw: i.isSellableRaw,
          notes: i.notes,
          units: unitsByItem.get(i.id) ?? [],
        }))}
        recentLedger={data.recentLedger.map((l) => ({
          id: l.id,
          inventoryItemId: l.inventoryItemId,
          movementType: l.movementType,
          unitCode: l.unitCode,
          baseDeltaTh: Number(l.baseDeltaTh),
          totalCostMinor: Number(l.totalCostMinor),
          notes: l.notes,
          actorName: l.actorName,
          createdAt: l.createdAt.toISOString(),
        }))}
      />
    </div>
  );
}
