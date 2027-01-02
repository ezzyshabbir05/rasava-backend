import { notFound } from 'next/navigation';
import { and, asc, eq } from 'drizzle-orm';
import {
  addonGroups,
  inventoryItems,
  kitchenStations,
  menuCategories,
  menuItemAddonGroups,
  menuItemVariations,
  menuItems,
  menuSchedules,
  variationTemplates,
} from '@/db/schema';
import type { AvailabilityWindow } from '@/lib/menu-validation';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { DishForm } from '../dish-form';

export const metadata = { title: 'Edit Dish' };

export default async function EditDishPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    notFound();
  }
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.menu.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const [item] = await tx
      .select({
        id: menuItems.id,
        name: menuItems.name,
        shortCode: menuItems.shortCode,
        kotPrintName: menuItems.kotPrintName,
        barcode: menuItems.barcode,
        description: menuItems.description,
        categoryId: menuItems.categoryId,
        dietaryType: menuItems.dietaryType,
        prepTimeMinutes: menuItems.prepTimeMinutes,
        allowDecimals: menuItems.allowDecimals,
        basePriceMinor: menuItems.basePriceMinor,
        mrpMinor: menuItems.mrpMinor,
        packingChargeMinor: menuItems.packingChargeMinor,
        packingChargeMode: menuItems.packingChargeMode,
        gstRateBps: menuItems.gstRateBps,
        isTaxInclusive: menuItems.isTaxInclusive,
        hsnSacCode: menuItems.hsnSacCode,
        kitchenStation: menuItems.kitchenStation,
        scheduleId: menuItems.scheduleId,
        directInventoryItemId: menuItems.directInventoryItemId,
        isAvailable: menuItems.isAvailable,
        isDiscountable: menuItems.isDiscountable,
        isOpenPrice: menuItems.isOpenPrice,
        hasVariations: menuItems.hasVariations,
      })
      .from(menuItems)
      .where(
        and(
          eq(menuItems.id, id),
          eq(menuItems.outletId, outlet.outletId),
          eq(menuItems.isActive, true),
        ),
      )
      .limit(1);

    if (!item) return null;

    const variations = await tx
      .select({
        id: menuItemVariations.id,
        templateId: menuItemVariations.templateId,
        department: menuItemVariations.department,
        name: menuItemVariations.name,
        shortCode: menuItemVariations.shortCode,
        barcode: menuItemVariations.barcode,
        mrpMinor: menuItemVariations.mrpMinor,
        priceMinor: menuItemVariations.priceMinor,
        packingChargeMinor: menuItemVariations.packingChargeMinor,
        gstRateBps: menuItemVariations.gstRateBps,
        kitchenStation: menuItemVariations.kitchenStation,
        scheduleId: menuItemVariations.scheduleId,
        isDefault: menuItemVariations.isDefault,
        isAvailable: menuItemVariations.isAvailable,
      })
      .from(menuItemVariations)
      .where(
        and(
          eq(menuItemVariations.menuItemId, id),
          eq(menuItemVariations.outletId, outlet.outletId),
          eq(menuItemVariations.isActive, true),
        ),
      )
      .orderBy(asc(menuItemVariations.displayOrder), asc(menuItemVariations.name));

    const allLinks = await tx
      .select({
        addonGroupId: menuItemAddonGroups.addonGroupId,
        menuItemVariationId: menuItemAddonGroups.menuItemVariationId,
        minChoicesOverride: menuItemAddonGroups.minChoicesOverride,
        maxChoicesOverride: menuItemAddonGroups.maxChoicesOverride,
        allowRepeatOverride: menuItemAddonGroups.allowRepeatOverride,
      })
      .from(menuItemAddonGroups)
      .where(and(eq(menuItemAddonGroups.menuItemId, id), eq(menuItemAddonGroups.outletId, outlet.outletId)))
      .orderBy(asc(menuItemAddonGroups.displayOrder));

    const itemAddonLinks = allLinks
      .filter((l) => l.menuItemVariationId === null)
      .map((l) => ({
        addonGroupId: l.addonGroupId,
        minChoicesOverride: l.minChoicesOverride,
        maxChoicesOverride: l.maxChoicesOverride,
        allowRepeatOverride: l.allowRepeatOverride,
      }));

    const varAddonMap = new Map<
      string,
      Array<{
        addonGroupId: string;
        minChoicesOverride: number | null;
        maxChoicesOverride: number | null;
        allowRepeatOverride: boolean | null;
      }>
    >();
    for (const l of allLinks) {
      if (!l.menuItemVariationId) continue;
      const list = varAddonMap.get(l.menuItemVariationId) ?? [];
      list.push({
        addonGroupId: l.addonGroupId,
        minChoicesOverride: l.minChoicesOverride,
        maxChoicesOverride: l.maxChoicesOverride,
        allowRepeatOverride: l.allowRepeatOverride,
      });
      varAddonMap.set(l.menuItemVariationId, list);
    }

    const groups = await tx
      .select({
        id: addonGroups.id,
        name: addonGroups.name,
        isRequired: addonGroups.isRequired,
        minChoices: addonGroups.minChoices,
        maxChoices: addonGroups.maxChoices,
        allowRepeat: addonGroups.allowRepeat,
      })
      .from(addonGroups)
      .where(and(eq(addonGroups.outletId, outlet.outletId), eq(addonGroups.isActive, true)))
      .orderBy(asc(addonGroups.displayOrder), asc(addonGroups.name));

    const categories = await tx
      .select({ id: menuCategories.id, name: menuCategories.name })
      .from(menuCategories)
      .where(and(eq(menuCategories.outletId, outlet.outletId), eq(menuCategories.isActive, true)))
      .orderBy(asc(menuCategories.displayOrder), asc(menuCategories.name));

    const stations = await tx
      .select({ id: kitchenStations.id, code: kitchenStations.code, name: kitchenStations.name })
      .from(kitchenStations)
      .where(and(eq(kitchenStations.outletId, outlet.outletId), eq(kitchenStations.isActive, true)))
      .orderBy(asc(kitchenStations.displayOrder), asc(kitchenStations.name));

    const schedules = await tx
      .select({
        id: menuSchedules.id,
        name: menuSchedules.name,
        windows: menuSchedules.windows,
      })
      .from(menuSchedules)
      .where(and(eq(menuSchedules.outletId, outlet.outletId), eq(menuSchedules.isActive, true)))
      .orderBy(asc(menuSchedules.name));

    const templates = await tx
      .select({
        id: variationTemplates.id,
        department: variationTemplates.department,
        name: variationTemplates.name,
      })
      .from(variationTemplates)
      .where(and(eq(variationTemplates.outletId, outlet.outletId), eq(variationTemplates.isActive, true)))
      .orderBy(asc(variationTemplates.department), asc(variationTemplates.displayOrder), asc(variationTemplates.name));

    const invItems = await tx
      .select({
        id: inventoryItems.id,
        name: inventoryItems.name,
        baseUnitCode: inventoryItems.baseUnitCode,
      })
      .from(inventoryItems)
      .where(and(eq(inventoryItems.outletId, outlet.outletId), eq(inventoryItems.isActive, true)))
      .orderBy(asc(inventoryItems.name))
      .limit(300);

    return {
      item: {
        ...item,
        dietaryType: item.dietaryType as 'VEG' | 'NON_VEG' | 'EGG',
        packingChargeMode: item.packingChargeMode as 'PER_ITEM' | 'FLAT',
        basePriceMinor: Number(item.basePriceMinor),
        mrpMinor: item.mrpMinor === null ? null : Number(item.mrpMinor),
        packingChargeMinor: Number(item.packingChargeMinor),
        variations: variations.map((v) => ({
          ...v,
          mrpMinor: v.mrpMinor === null ? null : Number(v.mrpMinor),
          priceMinor: Number(v.priceMinor),
          packingChargeMinor: v.packingChargeMinor === null ? null : Number(v.packingChargeMinor),
          addonLinks: varAddonMap.get(v.id) ?? [],
        })),
        addonLinks: itemAddonLinks,
      },
      categories,
      stations,
      groups,
      schedules: schedules.map((s) => ({
        id: s.id,
        name: s.name,
        windows: (Array.isArray(s.windows) ? s.windows : []) as AvailabilityWindow[],
      })),
      templates,
      inventoryItems: invItems,
    };
  });

  if (!data) notFound();

  return (
    <DishForm
      outletId={outlet.outletId}
      categories={data.categories}
      stations={data.stations}
      addonGroups={data.groups}
      schedules={data.schedules}
      variationTemplates={data.templates}
      inventoryItems={data.inventoryItems}
      initial={data.item}
    />
  );
}
