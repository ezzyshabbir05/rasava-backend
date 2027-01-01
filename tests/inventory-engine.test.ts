import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  allocateLandedCostMinor,
  computeAuditRowVariance,
  computeBaseQtyTh,
  computeBaseUnitCostMp,
  computeCostMinorFromBase,
  computeGstSplit,
  computeWeightedAvgCostMp,
  inventoryConfigSchema,
  isDatePeriodLocked,
  OWNERSHIP_PRESETS,
  renderInventoryDocNumber,
  resolveInventoryConfig,
  toThousandths,
} from '../src/lib/inventory-settings.ts';

describe('inventory-settings & domain math', () => {
  it('resolves partial inventory config with safe defaults and doc series', () => {
    const cfg = resolveInventoryConfig({
      costingMethod: 'FIFO',
      allowOverReceiptPct: 5,
      docNumberTemplates: { PO: 'PUR/{FY}/{SEQ:5}' },
    });
    assert.equal(cfg.costingMethod, 'FIFO');
    assert.equal(cfg.allowOverReceiptPct, 5);
    assert.equal(cfg.docNumberTemplates.PO, 'PUR/{FY}/{SEQ:5}');
    assert.equal(cfg.docNumberTemplates.GRN, 'GRN/{FY}/{SEQ:4}');
    assert.equal(cfg.blockNegativeBackofficeMoves, true);
    assert.ok(inventoryConfigSchema.safeParse(cfg).success);
  });

  it('provides recommended presets for COCO and CENTRAL_KITCHEN', () => {
    assert.equal(OWNERSHIP_PRESETS.COCO.recommendedConfig.requireIndentApproval, true);
    assert.equal(OWNERSHIP_PRESETS.COCO.recommendedConfig.allowDirectPurchaseWithoutPo, false);
    assert.equal(OWNERSHIP_PRESETS.CENTRAL_KITCHEN.recommendedConfig.allowRawMaterialSales, true);
  });

  it('performs exact integer-scaled unit conversion math without drift', () => {
    // 2.5 kg with 1 kg = 1000 g (factor_to_base_th = 1_000_000) => 2500 g => 2_500_000 _th
    const inputTh = toThousandths(2.5);
    const factorTh = toThousandths(1000);
    assert.equal(computeBaseQtyTh(inputTh, factorTh), 2_500_000);

    // ₹120/kg (12000 paise) => 12000 micro-paise/g => 2500 g costs 30000 paise (₹300)
    const unitMp = computeBaseUnitCostMp(12000, factorTh);
    assert.equal(unitMp, 12000);
    assert.equal(computeCostMinorFromBase(2_500_000, unitMp), 30000);
  });

  it('computes weighted-average cost correctly across positive and zero stock', () => {
    assert.equal(computeWeightedAvgCostMp(0, 5000, 1000, 12000), 12000);
    assert.equal(computeWeightedAvgCostMp(-500, 5000, 1000, 12000), 12000);
    assert.equal(computeWeightedAvgCostMp(1000, 10000, 1000, 20000), 15000);
  });

  it('allocates landed freight exactly with remainder on largest line', () => {
    const alloc = allocateLandedCostMinor([1000, 2000, 3000], 100);
    assert.equal(alloc.reduce((a, b) => a + b, 0), 100);
    assert.deepEqual(alloc, [16, 33, 51]);
  });

  it('splits GST into CGST/SGST intra-state and IGST inter-state', () => {
    const intra = computeGstSplit(10001, 500, '27', '27');
    assert.equal(intra.isInterState, false);
    assert.equal(intra.igstMinor, 0);
    assert.equal(intra.cgstMinor + intra.sgstMinor, intra.taxMinor);

    const inter = computeGstSplit(10000, 1800, '27', '29');
    assert.equal(inter.isInterState, true);
    assert.equal(inter.cgstMinor, 0);
    assert.equal(inter.sgstMinor, 0);
    assert.equal(inter.igstMinor, 1800);
  });

  it('renders FY-scoped document numbers and enforces period locks', () => {
    assert.equal(renderInventoryDocNumber('RMS/{FY}/{SEQ:4}', '2627', 42), 'RMS/2627/0042');
    assert.equal(isDatePeriodLocked('2026-04-01', '2026-03-31'), true);
    assert.equal(isDatePeriodLocked('2026-04-01', '2026-04-01'), false);
    assert.equal(isDatePeriodLocked(null, '2020-01-01'), false);
  });

  it('computes stock audit variance and unexplained variance accurately', () => {
    const res = computeAuditRowVariance({
      systemQtyTh: 10_000,
      countedQtyTh: 8_000,
      theoreticalUsageTh: 1_500,
      loggedWastageTh: 0,
      avgUnitCostMp: 10_000, // ₹0.10 per unit => 100 paise/1000? (10000 * 2000 / 1_000_000 = 20 paise)
    });
    assert.equal(res.varianceQtyTh, -2_000);
    assert.equal(res.varianceCostMinor, -20);
    assert.equal(res.unexplainedVarianceTh, -2_000);

    const eod = computeAuditRowVariance({
      systemQtyTh: 10_000,
      countedQtyTh: 8_000,
      theoreticalUsageTh: 1_500,
      loggedWastageTh: 0,
      unpostedTheoreticalUsageTh: 1_500,
      avgUnitCostMp: 10_000,
    });
    assert.equal(eod.unexplainedVarianceTh, -500);
  });
});
