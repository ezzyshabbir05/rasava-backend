import { and, asc, eq, sql } from 'drizzle-orm';
import {
  floorSections,
  menuCategories,
  menuItemPriceOverrides,
  menuItemVariations,
  menuItems,
  orderChannels,
  outletOrderChannels,
} from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { ChannelsClient } from './channels-client';

export const metadata = { title: 'Multi-Menu & Channels' };

export default async function MenuChannelsPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.menu.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const categories = await tx
      .select({ id: menuCategories.id, name: menuCategories.name })
      .from(menuCategories)
      .where(and(eq(menuCategories.outletId, outlet.outletId), eq(menuCategories.isActive, true)))
      .orderBy(asc(menuCategories.displayOrder), asc(menuCategories.name));

    const items = await tx
      .select({
        id: menuItems.id,
        name: menuItems.name,
        categoryId: menuItems.categoryId,
        categoryName: menuCategories.name,
        dietaryType: menuItems.dietaryType,
        basePriceMinor: menuItems.basePriceMinor,
      })
      .from(menuItems)
      .innerJoin(menuCategories, eq(menuCategories.id, menuItems.categoryId))
      .where(and(eq(menuItems.outletId, outlet.outletId), eq(menuItems.isActive, true)))
      .orderBy(asc(menuCategories.displayOrder), asc(menuItems.displayOrder), asc(menuItems.name));

    const variations = await tx
      .select({
        id: menuItemVariations.id,
        menuItemId: menuItemVariations.menuItemId,
        name: menuItemVariations.name,
        priceMinor: menuItemVariations.priceMinor,
      })
      .from(menuItemVariations)
      .innerJoin(menuItems, eq(menuItems.id, menuItemVariations.menuItemId))
      .where(
        and(
          eq(menuItemVariations.outletId, outlet.outletId),
          eq(menuItemVariations.isActive, true),
          eq(menuItems.isActive, true),
        ),
      )
      .orderBy(asc(menuItemVariations.displayOrder), asc(menuItemVariations.name));

    const sections = await tx
      .select({ id: floorSections.id, name: floorSections.name })
      .from(floorSections)
      .where(and(eq(floorSections.outletId, outlet.outletId), eq(floorSections.isActive, true)))
      .orderBy(asc(floorSections.displayOrder), asc(floorSections.name));

    const overrides = await tx
      .select({
        id: menuItemPriceOverrides.id,
        menuItemId: menuItemPriceOverrides.menuItemId,
        menuItemVariationId: menuItemPriceOverrides.menuItemVariationId,
        channelCode: menuItemPriceOverrides.channelCode,
        sectionId: menuItemPriceOverrides.sectionId,
        priceMinor: menuItemPriceOverrides.priceMinor,
        isVisible: menuItemPriceOverrides.isVisible,
      })
      .from(menuItemPriceOverrides)
      .where(eq(menuItemPriceOverrides.outletId, outlet.outletId));

    const channelRows = await tx
      .select({
        code: orderChannels.code,
        label: sql<string>`COALESCE(${outletOrderChannels.displayLabel}, ${orderChannels.label})`,
        isEnabled: sql<boolean>`COALESCE(${outletOrderChannels.isEnabled}, ${orderChannels.isActive})`,
      })
      .from(orderChannels)
      .leftJoin(
        outletOrderChannels,
        and(
          eq(outletOrderChannels.outletId, outlet.outletId),
          sql`upper(${outletOrderChannels.orderChannelCode}) = upper(${orderChannels.code})`,
        ),
      )
      .where(eq(orderChannels.tenantId, ctx.tenantId))
      .orderBy(sql`COALESCE(${outletOrderChannels.displayOrder}, ${orderChannels.displayOrder})`);

    const channels = channelRows
      .filter((c) => c.isEnabled)
      .map((c) => ({ code: c.code, label: c.label }));

    return {
      categories,
      items: items.map((i) => ({ ...i, basePriceMinor: Number(i.basePriceMinor) })),
      variations: variations.map((v) => ({ ...v, priceMinor: Number(v.priceMinor) })),
      sections,
      channels:
        channels.length > 0
          ? channels
          : [
              { code: 'DINE_IN', label: 'Dine-In' },
              { code: 'TAKEAWAY', label: 'Takeaway' },
              { code: 'DELIVERY', label: 'Delivery' },
            ],
      overrides: overrides.map((o) => ({
        ...o,
        priceMinor: o.priceMinor === null ? null : Number(o.priceMinor),
      })),
    };
  });

  return (
    <ChannelsClient
      key={outlet.outletId}
      outletId={outlet.outletId}
      categories={data.categories}
      items={data.items}
      variations={data.variations}
      sections={data.sections}
      channels={data.channels}
      overrides={data.overrides}
    />
  );
}
