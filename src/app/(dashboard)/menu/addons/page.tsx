import { and, asc, eq, sql } from 'drizzle-orm';
import {
  addonGroups,
  addonOptions,
  menuItemAddonGroups,
  variationTemplates,
} from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { AddonsClient } from './addons-client';

export const metadata = { title: 'Add-ons & Variations' };

export default async function MenuAddonsPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.menu.manage');

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const groups = await tx
      .select({
        id: addonGroups.id,
        name: addonGroups.name,
        description: addonGroups.description,
        isRequired: addonGroups.isRequired,
        minChoices: addonGroups.minChoices,
        maxChoices: addonGroups.maxChoices,
        allowRepeat: addonGroups.allowRepeat,
        maxQtyPerOption: addonGroups.maxQtyPerOption,
        displayOrder: addonGroups.displayOrder,
        usedByCount: sql<number>`(SELECT COUNT(DISTINCT ${menuItemAddonGroups.menuItemId})::int FROM ${menuItemAddonGroups} WHERE ${menuItemAddonGroups.addonGroupId} = ${addonGroups.id})`,
      })
      .from(addonGroups)
      .where(and(eq(addonGroups.outletId, outlet.outletId), eq(addonGroups.isActive, true)))
      .orderBy(asc(addonGroups.displayOrder), asc(addonGroups.name));

    const options = await tx
      .select({
        id: addonOptions.id,
        addonGroupId: addonOptions.addonGroupId,
        name: addonOptions.name,
        shortCode: addonOptions.shortCode,
        dietaryType: addonOptions.dietaryType,
        priceMinor: addonOptions.priceMinor,
        isDefault: addonOptions.isDefault,
        isAvailable: addonOptions.isAvailable,
      })
      .from(addonOptions)
      .where(and(eq(addonOptions.outletId, outlet.outletId), eq(addonOptions.isActive, true)))
      .orderBy(asc(addonOptions.displayOrder), asc(addonOptions.name));

    const templates = await tx
      .select({
        id: variationTemplates.id,
        department: variationTemplates.department,
        name: variationTemplates.name,
        displayOrder: variationTemplates.displayOrder,
      })
      .from(variationTemplates)
      .where(and(eq(variationTemplates.outletId, outlet.outletId), eq(variationTemplates.isActive, true)))
      .orderBy(asc(variationTemplates.department), asc(variationTemplates.displayOrder), asc(variationTemplates.name));

    return {
      groups: groups.map((g) => ({ ...g, usedByCount: Number(g.usedByCount ?? 0) })),
      options: options.map((o) => ({ ...o, priceMinor: Number(o.priceMinor) })),
      templates,
    };
  });

  return (
    <AddonsClient
      outletId={outlet.outletId}
      groups={data.groups}
      options={data.options}
      variationTemplates={data.templates}
    />
  );
}
