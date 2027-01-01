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
import { CHANNEL_TEMPLATES, getArchetypePreset } from '../outlet-capabilities.ts';
import { generateUuidV7 } from './crypto.ts';

/**
 * Idempotently seeds India-first, archetype-driven defaults for a tenant & outlet via Drizzle ORM.
 */
export async function ensureOutletDefaults(
  tx: DbOrTx,
  tenantId: string,
  outletId: string,
): Promise<void> {
  const [ot] = await tx
    .select({ outletType: outlets.outletType })
    .from(outlets)
    .where(eq(outlets.id, outletId))
    .limit(1);
  const preset = getArchetypePreset(ot?.outletType);

  await tx
    .insert(outletSyncCursors)
    .values({ outletId, tenantId })
    .onConflictDoNothing({ target: outletSyncCursors.outletId });

  await tx
    .insert(outletSettings)
    .values({
      outletId,
      tenantId,
      taxPricingMode: preset.settingsDefaults.taxPricingMode,
      autoPrintBill: preset.settingsDefaults.autoPrintBill,
      autoPrintKot: preset.settingsDefaults.autoPrintKot,
      inventoryMode: preset.settingsDefaults.inventoryMode,
      autoUnavailableOnZeroStock: preset.settingsDefaults.autoUnavailableOnZeroStock,
      kdsWarningMinutes: preset.settingsDefaults.kdsWarningMinutes,
      kdsOverdueMinutes: preset.settingsDefaults.kdsOverdueMinutes,
      receiptShowHsn: preset.settingsDefaults.receiptShowHsn,
      operationalConfig: preset.config,
    })
    .onConflictDoNothing({ target: outletSettings.outletId });

  // Seed core channel templates plus any channel referenced by this archetype.
  const seedCodes = new Set(['DINE_IN', 'TAKEAWAY', 'DELIVERY', ...preset.enabledChannels]);
  for (const code of seedCodes) {
    const tpl = CHANNEL_TEMPLATES[code];
    if (!tpl) continue;
    await tx
      .insert(orderChannels)
      .values({
        id: generateUuidV7(),
        tenantId,
        code: tpl.code,
        label: tpl.label,
        requiresTable: tpl.requiresTable,
        requiresAddress: tpl.requiresAddress,
        requiresPhone: tpl.requiresPhone,
        requiresRider: tpl.requiresRider,
        paymentTimingOverride: tpl.paymentTimingOverride,
        kitchenHandlingHint: tpl.kitchenHandlingHint,
        taxSupplyType: tpl.taxSupplyType,
        autoApplyPackingCharges: tpl.autoApplyPackingCharges,
        channelShortPrefix: tpl.channelShortPrefix,
        allowDiscounts: tpl.allowDiscounts,
        displayOrder: tpl.displayOrder,
      })
      .onConflictDoNothing({ target: [orderChannels.tenantId, orderChannels.code] });

    await tx
      .insert(outletOrderChannels)
      .values({
        outletId,
        orderChannelCode: tpl.code,
        tenantId,
        isEnabled: preset.enabledChannels.includes(tpl.code),
        displayOrder: tpl.displayOrder,
      })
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

  for (const [idx, st] of preset.stations.entries()) {
    await tx
      .insert(kitchenStations)
      .values({
        id: generateUuidV7(),
        tenantId,
        outletId,
        code: st.code,
        name: st.name,
        displayOrder: idx + 1,
      })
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

  const [presetNote] = await tx
    .select({ cnt: count() })
    .from(cookingInstructionPresets)
    .where(and(eq(cookingInstructionPresets.tenantId, tenantId), isNull(cookingInstructionPresets.outletId)));
  if (Number(presetNote?.cnt ?? 0) === 0) {
    await tx.insert(cookingInstructionPresets).values(
      preset.cookingNotes.map((label, i) => ({
        id: generateUuidV7(),
        tenantId,
        outletId: null,
        label,
        displayOrder: i + 1,
      })),
    );
  }
}
