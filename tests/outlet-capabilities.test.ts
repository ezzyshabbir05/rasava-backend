import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHANNEL_TEMPLATES,
  diffArchetypePreset,
  getArchetypePreset,
  getModuleVisibility,
  operationalConfigSchema,
  OUTLET_ARCHETYPES,
  OUTLET_TYPE_CODES,
  resolveOperationalConfig,
} from '../src/lib/outlet-capabilities.ts';
import { isServiceChargeLabel, validateInvoiceTemplateRule46 } from '../src/lib/billing-validation.ts';

test('all 14 restaurant archetypes satisfy strict Zod operationalConfigSchema', () => {
  assert.equal(OUTLET_TYPE_CODES.length, 14);
  for (const code of OUTLET_TYPE_CODES) {
    const preset = OUTLET_ARCHETYPES[code];
    assert.ok(preset, `Missing preset for ${code}`);
    const parsed = operationalConfigSchema.safeParse(preset.config);
    assert.equal(parsed.success, true, `Preset ${code} failed schema: ${parsed.success ? '' : parsed.error.message}`);
    assert.ok(preset.enabledChannels.length >= 1, `${code} must enable at least 1 channel`);
    assert.ok(preset.stations.length >= 1, `${code} must seed at least 1 station`);
    for (const ch of preset.enabledChannels) {
      assert.ok(CHANNEL_TEMPLATES[ch], `Unknown channel template ${ch} in ${code}`);
    }
  }
});

test('resolveOperationalConfig safely handles null, empty, and partial legacy blobs', () => {
  const fromNull = resolveOperationalConfig('QSR', null);
  assert.equal(fromNull.service.paymentTiming, 'PAY_FIRST');
  assert.equal(fromNull.service.tableManagementMode, 'OFF');
  assert.equal(fromNull.token.numberingMode, 'DAILY_TOKEN');

  const partial = resolveOperationalConfig('CAFE', {
    service: { openTabsEnabled: true },
  });
  assert.equal(partial.service.openTabsEnabled, true);
  assert.equal(partial.service.paymentTiming, 'BY_CHANNEL');
  assert.equal(partial.catalog.modifiersPromptMode, 'AUTO_CONVERSATIONAL');

  const unknown = resolveOperationalConfig('UNKNOWN_FORMAT', undefined);
  assert.equal(unknown.service.defaultPosMode, 'TABLES');
});

test('diffArchetypePreset highlights behavioral changes clearly', () => {
  const fineDine = getArchetypePreset('FINE_DINING').config;
  const qsr = getArchetypePreset('QSR').config;
  const diffs = diffArchetypePreset(fineDine, qsr);
  const paths = new Set(diffs.map((d) => d.path));
  assert.ok(paths.has('service.defaultPosMode'));
  assert.ok(paths.has('service.paymentTiming'));
  assert.ok(paths.has('service.tableManagementMode'));
  assert.ok(paths.has('token.numberingMode'));
  assert.ok(paths.has('kitchen.coursingMode'));
  assert.equal(diffArchetypePreset(qsr, qsr).length, 0);
});

test('getModuleVisibility hides irrelevant sections for QSR and Cloud Kitchen', () => {
  const qsr = getArchetypePreset('QSR');
  const qsrVis = getModuleVisibility(qsr.config, qsr.settingsDefaults.inventoryMode);
  assert.equal(qsrVis.floorplan, false);
  assert.equal(qsrVis.reservations, false);
  assert.equal(qsrVis.waitlist, false);
  assert.equal(qsrVis.inventory, true);
  assert.equal(qsrVis.procurement, false);

  const truck = getArchetypePreset('FOOD_TRUCK_KIOSK');
  const truckVis = getModuleVisibility(truck.config, truck.settingsDefaults.inventoryMode);
  assert.equal(truckVis.floorplan, false);
  assert.equal(truckVis.inventory, false);
  assert.equal(truckVis.procurement, false);
  assert.equal(truckVis.crm, false);

  const fine = getArchetypePreset('FINE_DINING');
  const fineVis = getModuleVisibility(fine.config, fine.settingsDefaults.inventoryMode);
  assert.equal(fineVis.floorplan, true);
  assert.equal(fineVis.reservations, true);
  assert.equal(fineVis.procurement, true);
});

test('compliance invariants remain enforced regardless of archetype', () => {
  assert.equal(validateInvoiceTemplateRule46('INV/{FY}/{SEQ:5}', 16), null);
  assert.ok(validateInvoiceTemplateRule46('LONGPREFIX/{FY}/{SEQ:6}', 16));
  assert.equal(isServiceChargeLabel('Service Charge'), true);
});

test('retail vs restaurant GST supply types configured accurately for bakery and mithai', () => {
  assert.equal(CHANNEL_TEMPLATES.RETAIL_COUNTER.taxSupplyType, 'GOODS_RETAIL');
  assert.equal(CHANNEL_TEMPLATES.DINE_IN.taxSupplyType, 'RESTAURANT_SERVICE');
  assert.equal(OUTLET_ARCHETYPES.BAKERY.config.taxExtras.dualTaxSupplyEnabled, true);
  assert.equal(OUTLET_ARCHETYPES.SWEET_SHOP_MITHAI.config.taxExtras.dualTaxSupplyEnabled, true);
  assert.equal(OUTLET_ARCHETYPES.BAR.config.taxExtras.liquorVatEnabled, true);
  assert.equal(OUTLET_ARCHETYPES.BAR.settingsDefaults.dayCutoffHour, 5);
});
