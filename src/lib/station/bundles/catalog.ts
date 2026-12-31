import { and, asc, eq, isNotNull, lte, sql } from 'drizzle-orm';
import type { DbOrTx } from '@/db';
import {
  addonGroups,
  addonOptions,
  menuCategories,
  menuItemAddonGroups,
  menuItemPriceOverrides,
  menuItems,
  menuItemVariations,
  outletSyncCursors,
} from '@/db/schema';

function num(v: string | number | null | undefined): number {
  return Number(v ?? 0);
}
function numOpt(v: string | number | null | undefined): number | null {
  return v === null || v === undefined ? null : Number(v);
}
function isoOpt(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

async function autoRestoreAvailabilityTx(tx: DbOrTx, outletId: string): Promise<number> {
  const r1 = await tx
    .update(menuItems)
    .set({ isAvailable: true, autoTurnOnAt: null, version: sql`${menuItems.version} + 1` })
    .where(
      and(
        eq(menuItems.outletId, outletId),
        eq(menuItems.isAvailable, false),
        isNotNull(menuItems.autoTurnOnAt),
        lte(menuItems.autoTurnOnAt, sql`now()`),
      ),
    )
    .returning({ id: menuItems.id });

  const r2 = await tx
    .update(menuItemVariations)
    .set({ isAvailable: true, autoTurnOnAt: null, version: sql`${menuItemVariations.version} + 1` })
    .where(
      and(
        eq(menuItemVariations.outletId, outletId),
        eq(menuItemVariations.isAvailable, false),
        isNotNull(menuItemVariations.autoTurnOnAt),
        lte(menuItemVariations.autoTurnOnAt, sql`now()`),
      ),
    )
    .returning({ id: menuItemVariations.id });

  const r3 = await tx
    .update(addonOptions)
    .set({ isAvailable: true, autoTurnOnAt: null, version: sql`${addonOptions.version} + 1` })
    .where(
      and(
        eq(addonOptions.outletId, outletId),
        eq(addonOptions.isAvailable, false),
        isNotNull(addonOptions.autoTurnOnAt),
        lte(addonOptions.autoTurnOnAt, sql`now()`),
      ),
    )
    .returning({ id: addonOptions.id });

  const total = r1.length + r2.length + r3.length;
  if (total > 0) {
    await tx
      .update(outletSyncCursors)
      .set({ catalogVersion: sql`${outletSyncCursors.catalogVersion} + 1` })
      .where(eq(outletSyncCursors.outletId, outletId));
  }
  return total;
}

export async function loadCatalogBundle(
  tx: DbOrTx,
  tenantId: string,
  outletId: string,
) {
  await autoRestoreAvailabilityTx(tx, outletId);

  const categories = await tx
    .select({
      id: menuCategories.id,
      outlet_id: menuCategories.outletId,
      name: menuCategories.name,
      description: menuCategories.description,
      image_url: menuCategories.imageUrl,
      default_kitchen_station: menuCategories.defaultKitchenStation,
      default_gst_rate_bps: menuCategories.defaultGstRateBps,
      availability_schedule: menuCategories.availabilitySchedule,
      display_order: menuCategories.displayOrder,
      is_active: menuCategories.isActive,
      version: menuCategories.version,
    })
    .from(menuCategories)
    .where(and(eq(menuCategories.tenantId, tenantId), eq(menuCategories.outletId, outletId)))
    .orderBy(asc(menuCategories.displayOrder), asc(menuCategories.name));

  const groups = await tx
    .select({
      id: addonGroups.id,
      outlet_id: addonGroups.outletId,
      name: addonGroups.name,
      is_required: addonGroups.isRequired,
      max_choices: addonGroups.maxChoices,
      allow_repeat: addonGroups.allowRepeat,
      is_active: addonGroups.isActive,
      version: addonGroups.version,
      used_by_count: sql<number>`(SELECT COUNT(DISTINCT ${menuItemAddonGroups.menuItemId})::int FROM ${menuItemAddonGroups} WHERE ${menuItemAddonGroups.addonGroupId} = ${addonGroups.id})`,
    })
    .from(addonGroups)
    .where(and(eq(addonGroups.tenantId, tenantId), eq(addonGroups.outletId, outletId)))
    .orderBy(asc(addonGroups.name));

  const options = await tx
    .select({
      id: addonOptions.id,
      outlet_id: addonOptions.outletId,
      addon_group_id: addonOptions.addonGroupId,
      name: addonOptions.name,
      dietary_type: addonOptions.dietaryType,
      price_minor: addonOptions.priceMinor,
      is_default: addonOptions.isDefault,
      is_available: addonOptions.isAvailable,
      auto_turn_on_at: addonOptions.autoTurnOnAt,
      is_active: addonOptions.isActive,
      display_order: addonOptions.displayOrder,
      version: addonOptions.version,
    })
    .from(addonOptions)
    .where(and(eq(addonOptions.tenantId, tenantId), eq(addonOptions.outletId, outletId)))
    .orderBy(asc(addonOptions.displayOrder), asc(addonOptions.name));

  const links = await tx
    .select({
      id: menuItemAddonGroups.id,
      outlet_id: menuItemAddonGroups.outletId,
      menu_item_id: menuItemAddonGroups.menuItemId,
      menu_item_variation_id: menuItemAddonGroups.menuItemVariationId,
      addon_group_id: menuItemAddonGroups.addonGroupId,
      display_order: menuItemAddonGroups.displayOrder,
    })
    .from(menuItemAddonGroups)
    .where(and(eq(menuItemAddonGroups.tenantId, tenantId), eq(menuItemAddonGroups.outletId, outletId)))
    .orderBy(asc(menuItemAddonGroups.displayOrder));

  const items = await tx
    .select({
      id: menuItems.id,
      outlet_id: menuItems.outletId,
      category_id: menuItems.categoryId,
      category_name: menuCategories.name,
      name: menuItems.name,
      short_code: menuItems.shortCode,
      kot_print_name: menuItems.kotPrintName,
      barcode: menuItems.barcode,
      mrp_minor: menuItems.mrpMinor,
      description: menuItems.description,
      image_url: menuItems.imageUrl,
      item_kind: menuItems.itemKind,
      dietary_type: menuItems.dietaryType,
      tags: menuItems.tags,
      order_types: menuItems.orderTypes,
      prep_time_minutes: menuItems.prepTimeMinutes,
      allow_decimals: menuItems.allowDecimals,
      unit_label: menuItems.unitLabel,
      base_price_minor: menuItems.basePriceMinor,
      packing_charge_minor: menuItems.packingChargeMinor,
      packing_charge_mode: menuItems.packingChargeMode,
      gst_rate_bps: menuItems.gstRateBps,
      is_tax_inclusive: menuItems.isTaxInclusive,
      hsn_sac_code: menuItems.hsnSacCode,
      kitchen_station: menuItems.kitchenStation,
      availability_schedule: menuItems.availabilitySchedule,
      has_variations: menuItems.hasVariations,
      is_favorite: menuItems.isFavorite,
      is_discountable: menuItems.isDiscountable,
      is_open_price: menuItems.isOpenPrice,
      is_available: menuItems.isAvailable,
      auto_turn_on_at: menuItems.autoTurnOnAt,
      direct_inventory_item_id: menuItems.directInventoryItemId,
      display_order: menuItems.displayOrder,
      is_active: menuItems.isActive,
      version: menuItems.version,
    })
    .from(menuItems)
    .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
    .where(and(eq(menuItems.tenantId, tenantId), eq(menuItems.outletId, outletId)))
    .orderBy(asc(menuCategories.displayOrder), asc(menuItems.displayOrder), asc(menuItems.name));

  const variations = await tx
    .select({
      id: menuItemVariations.id,
      outlet_id: menuItemVariations.outletId,
      menu_item_id: menuItemVariations.menuItemId,
      name: menuItemVariations.name,
      short_code: menuItemVariations.shortCode,
      barcode: menuItemVariations.barcode,
      mrp_minor: menuItemVariations.mrpMinor,
      price_minor: menuItemVariations.priceMinor,
      packing_charge_minor: menuItemVariations.packingChargeMinor,
      gst_rate_bps: menuItemVariations.gstRateBps,
      kitchen_station: menuItemVariations.kitchenStation,
      is_default: menuItemVariations.isDefault,
      is_available: menuItemVariations.isAvailable,
      auto_turn_on_at: menuItemVariations.autoTurnOnAt,
      is_active: menuItemVariations.isActive,
      display_order: menuItemVariations.displayOrder,
      version: menuItemVariations.version,
    })
    .from(menuItemVariations)
    .where(and(eq(menuItemVariations.tenantId, tenantId), eq(menuItemVariations.outletId, outletId)))
    .orderBy(asc(menuItemVariations.displayOrder), asc(menuItemVariations.name));

  const overrides = await tx
    .select({
      id: menuItemPriceOverrides.id,
      outlet_id: menuItemPriceOverrides.outletId,
      menu_item_id: menuItemPriceOverrides.menuItemId,
      menu_item_variation_id: menuItemPriceOverrides.menuItemVariationId,
      section_id: menuItemPriceOverrides.sectionId,
      channel_code: menuItemPriceOverrides.channelCode,
      price_minor: menuItemPriceOverrides.priceMinor,
    })
    .from(menuItemPriceOverrides)
    .where(eq(menuItemPriceOverrides.outletId, outletId));

  return {
    categories: categories.map((r) => ({ ...r, version: num(r.version) })),
    addon_groups: groups.map((r) => ({
      ...r,
      version: num(r.version),
      used_by_count: num(r.used_by_count),
    })),
    addon_options: options.map((r) => ({
      ...r,
      price_minor: num(r.price_minor),
      auto_turn_on_at: isoOpt(r.auto_turn_on_at),
      version: num(r.version),
    })),
    menu_item_addon_groups: links,
    items: items.map((r) => ({
      ...r,
      mrp_minor: numOpt(r.mrp_minor),
      base_price_minor: num(r.base_price_minor),
      packing_charge_minor: num(r.packing_charge_minor),
      auto_turn_on_at: isoOpt(r.auto_turn_on_at),
      version: num(r.version),
    })),
    menu_item_variations: variations.map((r) => ({
      ...r,
      mrp_minor: numOpt(r.mrp_minor),
      price_minor: num(r.price_minor),
      packing_charge_minor: numOpt(r.packing_charge_minor),
      auto_turn_on_at: isoOpt(r.auto_turn_on_at),
      version: num(r.version),
    })),
    price_overrides: overrides.map((r) => ({
      ...r,
      price_minor: num(r.price_minor),
    })),
  };
}
