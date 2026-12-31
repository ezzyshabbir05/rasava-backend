import { and, count, eq, isNull } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.ts';
import {
  cancellationReasons,
  cookingInstructionPresets,
  kitchenStations,
  orderChannels,
  outletOrderChannels,
  outletPaymentMethods,
  outlets,
  outletSettings,
  outletSyncCursors,
  paymentMethods,
} from '../../db/schema/index.ts';
import { generateUuidV7 } from './crypto.ts';

/**
 * Idempotently seeds India-first defaults for a tenant & outlet via Drizzle ORM.
 */
export async function ensureOutletDefaults(
  tx: DbOrTx,
  tenantId: string,
  outletId: string,
): Promise<void> {
  await tx
    .insert(outletSyncCursors)
    .values({ outletId, tenantId })
    .onConflictDoNothing({ target: outletSyncCursors.outletId });

  await tx
    .insert(outletSettings)
    .values({ outletId, tenantId })
    .onConflictDoNothing({ target: outletSettings.outletId });

  for (const [code, label, requiresTable, requiresAddress, requiresPhone, displayOrder] of [
    ['DINE_IN', 'Dine-In', true, false, false, 1],
    ['TAKEAWAY', 'Takeaway', false, false, false, 2],
    ['DELIVERY', 'Delivery', false, true, true, 3],
  ] as const) {
    await tx
      .insert(orderChannels)
      .values({
        id: generateUuidV7(),
        tenantId,
        code,
        label,
        requiresTable,
        requiresAddress,
        requiresPhone,
        displayOrder,
      })
      .onConflictDoNothing({ target: [orderChannels.tenantId, orderChannels.code] });
  }

  const [ot] = await tx
    .select({ outletType: outlets.outletType })
    .from(outlets)
    .where(eq(outlets.id, outletId))
    .limit(1);
  const outletType = ot?.outletType ?? 'DINE_IN';
  const dineInDefault = !['CLOUD_KITCHEN', 'QSR', 'BAKERY'].includes(outletType);

  for (const [orderChannelCode, displayOrder, isEnabled] of [
    ['DINE_IN', 1, dineInDefault],
    ['TAKEAWAY', 2, true],
    ['DELIVERY', 3, true],
  ] as const) {
    await tx
      .insert(outletOrderChannels)
      .values({ outletId, orderChannelCode, tenantId, isEnabled, displayOrder })
      .onConflictDoNothing({
        target: [outletOrderChannels.outletId, outletOrderChannels.orderChannelCode],
      });
  }

  for (const [code, name, isCreditAccount, requiresReference, requiresCustomer, displayOrder] of [
    ['CASH', 'Cash', false, false, false, 1],
    ['UPI', 'UPI', false, true, false, 2],
    ['CARD', 'Card', false, true, false, 3],
    ['CREDIT', 'Credit / Khata', true, false, true, 4],
    ['COMP', 'Complimentary', false, false, false, 5],
  ] as const) {
    await tx
      .insert(paymentMethods)
      .values({
        id: generateUuidV7(),
        tenantId,
        code,
        name,
        isCreditAccount,
        requiresReference,
        requiresCustomer,
        displayOrder,
      })
      .onConflictDoNothing({ target: [paymentMethods.tenantId, paymentMethods.code] });

    await tx
      .insert(outletPaymentMethods)
      .values({
        outletId,
        paymentMethodCode: code,
        tenantId,
        isEnabled: true,
        displayOrder,
      })
      .onConflictDoNothing({
        target: [outletPaymentMethods.outletId, outletPaymentMethods.paymentMethodCode],
      });
  }

  for (const [code, name, displayOrder] of [
    ['MAIN', 'Main Kitchen', 1],
    ['TANDOOR', 'Tandoor', 2],
    ['BAR', 'Bar & Beverages', 3],
    ['DESSERT', 'Desserts', 4],
  ] as const) {
    await tx
      .insert(kitchenStations)
      .values({ id: generateUuidV7(), tenantId, outletId, code, name, displayOrder })
      .onConflictDoNothing({ target: [kitchenStations.outletId, kitchenStations.code] });
  }

  for (const [reason, displayOrder] of [
    ['Guest changed mind', 1],
    ['Wrong item punched', 2],
    ['Out of stock', 3],
    ['Duplicate order', 4],
    ['Delayed preparation', 5],
  ] as const) {
    await tx
      .insert(cancellationReasons)
      .values({ id: generateUuidV7(), tenantId, reason, displayOrder })
      .onConflictDoNothing({ target: [cancellationReasons.tenantId, cancellationReasons.reason] });
  }

  const [preset] = await tx
    .select({ cnt: count() })
    .from(cookingInstructionPresets)
    .where(and(eq(cookingInstructionPresets.tenantId, tenantId), isNull(cookingInstructionPresets.outletId)));
  if (Number(preset?.cnt ?? 0) === 0) {
    const labels = ['Jain', 'No Onion / Garlic', 'Less Spicy', 'Extra Spicy', 'No Sugar', 'Kids Mild'];
    await tx.insert(cookingInstructionPresets).values(
      labels.map((label, i) => ({
        id: generateUuidV7(),
        tenantId,
        outletId: null,
        label,
        displayOrder: i + 1,
      })),
    );
  }
}
