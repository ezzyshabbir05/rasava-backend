import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeAdvanceBalanceMinor,
  computeLiquorMlDeduction,
  computeSplitTaxBuckets,
  isHappyHourActive,
} from '../src/lib/vertical-modules.ts';

test('isHappyHourActive matches daytime and overnight IST windows accurately', () => {
  const rule = {
    isActive: true,
    daysOfWeek: [1, 2, 3, 4, 5], // Mon–Fri
    startTime: '17:00',
    endTime: '20:00',
    discountBps: 2000,
    categoryIds: [],
    channelCodes: ['BAR_TAB', 'DINE_IN'],
  };

  // Monday 18:30 IST = 2026-06-15T13:00:00Z
  assert.equal(
    isHappyHourActive(rule, { nowUtc: new Date('2026-06-15T13:00:00Z'), channelCode: 'BAR_TAB' }),
    true,
  );
  // Monday 18:30 IST on disallowed channel TAKEAWAY
  assert.equal(
    isHappyHourActive(rule, { nowUtc: new Date('2026-06-15T13:00:00Z'), channelCode: 'TAKEAWAY' }),
    false,
  );
  // Sunday 18:30 IST (day 7)
  assert.equal(
    isHappyHourActive(rule, { nowUtc: new Date('2026-06-14T13:00:00Z'), channelCode: 'BAR_TAB' }),
    false,
  );

  const overnight = {
    isActive: true,
    daysOfWeek: [5], // Friday night into Saturday morning
    startTime: '22:00',
    endTime: '02:00',
    discountBps: 1500,
    categoryIds: [],
    channelCodes: [],
  };
  // Saturday 01:15 IST = 2026-06-19T19:45:00Z -> belongs to Friday's window!
  assert.equal(
    isHappyHourActive(overnight, { nowUtc: new Date('2026-06-19T19:45:00Z') }),
    true,
  );
  // Saturday 02:30 IST = 2026-06-19T21:00:00Z -> outside window!
  assert.equal(
    isHappyHourActive(overnight, { nowUtc: new Date('2026-06-19T21:00:00Z') }),
    false,
  );
});

test('computeSplitTaxBuckets isolates Liquor VAT, Retail Goods HSN, and 5%/18% Restaurant GST', () => {
  const res = computeSplitTaxBuckets([
    { taxableMinor: 100_000, taxRegime: 'GST', gstRateBps: 500, channelTaxSupplyType: 'RESTAURANT_SERVICE' },
    { taxableMinor: 50_000, taxRegime: 'GST', gstRateBps: 1200, channelTaxSupplyType: 'GOODS_RETAIL' },
    { taxableMinor: 200_000, taxRegime: 'STATE_VAT', vatRateBps: 2500 },
  ]);
  assert.equal(res.gstRestaurantServiceTaxableMinor, 100_000);
  assert.equal(res.gstRestaurantServiceTaxMinor, 5_000);
  assert.equal(res.gstGoodsRetailTaxableMinor, 50_000);
  assert.equal(res.gstGoodsRetailTaxMinor, 6_000);
  assert.equal(res.stateVatTaxableMinor, 200_000);
  assert.equal(res.stateVatTaxMinor, 50_000);
  assert.equal(res.totalTaxMinor, 61_000);

  // Specified premises hotel > ₹7,500 switches restaurant service GST to 18% while keeping liquor VAT separate
  const hotel = computeSplitTaxBuckets(
    [
      { taxableMinor: 100_000, taxRegime: 'GST', gstRateBps: 500, channelTaxSupplyType: 'RESTAURANT_SERVICE' },
      { taxableMinor: 100_000, taxRegime: 'STATE_VAT', vatRateBps: 2000 },
    ],
    true,
  );
  assert.equal(hotel.gstRestaurantServiceTaxMinor, 18_000);
  assert.equal(hotel.stateVatTaxMinor, 20_000);
});

test('computeAdvanceBalanceMinor clamps deposits safely and computes balance due', () => {
  assert.deepEqual(computeAdvanceBalanceMinor(250_000, 100_000), {
    depositMinor: 100_000,
    balanceDueMinor: 150_000,
    isFullyPrepaid: false,
  });
  assert.deepEqual(computeAdvanceBalanceMinor(250_000, 300_000), {
    depositMinor: 250_000,
    balanceDueMinor: 0,
    isFullyPrepaid: true,
  });
});

test('computeLiquorMlDeduction handles standard pegs and fractional pours', () => {
  assert.equal(computeLiquorMlDeduction(60, 2000), 120);
  assert.equal(computeLiquorMlDeduction(30, 1500), 45);
  assert.equal(computeLiquorMlDeduction(0, 1000), 0);
});

test('isHappyHourActive rejects omitted channel/category when rule is restricted', () => {
  const restricted = {
    isActive: true,
    daysOfWeek: [1, 2, 3, 4, 5],
    startTime: '17:00',
    endTime: '20:00',
    discountBps: 2000,
    categoryIds: ['cat-drinks'],
    channelCodes: ['BAR_TAB'],
  };
  assert.equal(isHappyHourActive(restricted, { nowUtc: new Date('2026-06-15T13:00:00Z') }), false);
  assert.equal(
    isHappyHourActive(restricted, { nowUtc: new Date('2026-06-15T13:00:00Z'), channelCode: 'BAR_TAB' }),
    false,
  );
  assert.equal(
    isHappyHourActive(restricted, {
      nowUtc: new Date('2026-06-15T13:00:00Z'),
      channelCode: 'BAR_TAB',
      categoryId: 'cat-drinks',
    }),
    true,
  );
});
