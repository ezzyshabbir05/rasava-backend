import assert from 'node:assert/strict';
import test from 'node:test';
import {
  availabilityScheduleSchema,
  formatScheduleSummary,
  getPgUniqueViolationMessage,
  isNoOpOverride,
  isWindowsActiveAt,
  resolveAutoTurnOnAt,
  roundPriceMinor,
  validateCardinality,
} from '../src/lib/menu-validation.ts';

test('availabilityScheduleSchema accepts normal and overnight windows', () => {
  assert.equal(
    availabilityScheduleSchema.safeParse({
      windows: [{ days: [1, 2, 3, 4, 5], start: '07:00', end: '11:30' }],
    }).success,
    true,
  );
  assert.equal(
    availabilityScheduleSchema.safeParse({
      windows: [{ start: '22:00', end: '02:00' }],
    }).success,
    true,
  );
});

test('availabilityScheduleSchema rejects empty windows and bad times/days', () => {
  assert.equal(availabilityScheduleSchema.safeParse({ windows: [] }).success, false);
  assert.equal(
    availabilityScheduleSchema.safeParse({
      windows: [{ days: [8], start: '09:00', end: '17:00' }],
    }).success,
    false,
  );
  assert.equal(
    availabilityScheduleSchema.safeParse({
      windows: [{ start: '25:00', end: '17:00' }],
    }).success,
    false,
  );
});

test('formatScheduleSummary formats daily, weekday subset, and multiple windows', () => {
  assert.equal(formatScheduleSummary(null), 'Always available');
  assert.equal(
    formatScheduleSummary({ windows: [{ start: '08:00', end: '12:00' }] }),
    'Daily · 08:00–12:00',
  );
  assert.equal(
    formatScheduleSummary({ windows: [{ days: [6, 7], start: '10:00', end: '15:00' }] }),
    'Sat, Sun · 10:00–15:00',
  );
  assert.equal(
    formatScheduleSummary({
      windows: [
        { start: '08:00', end: '11:00' },
        { start: '18:00', end: '22:00' },
      ],
    }),
    '2 time windows',
  );
});

test('validateCardinality enforces min/max invariants', () => {
  assert.equal(validateCardinality(0, null), null);
  assert.equal(validateCardinality(1, 1), null);
  assert.equal(validateCardinality(2, 5), null);
  assert.ok(validateCardinality(-1, null));
  assert.ok(validateCardinality(0, 0));
  assert.ok(validateCardinality(3, 2));
});

test('isNoOpOverride and roundPriceMinor enforce sparsity and rounding', () => {
  assert.equal(isNoOpOverride(null, true), true);
  assert.equal(isNoOpOverride(null, false), false);
  assert.equal(isNoOpOverride(25000, true), false);
  assert.equal(roundPriceMinor(25000 * 1.15, 5), 29000);
  assert.equal(roundPriceMinor(25000 * 1.0, 5), 25000);
  assert.equal(roundPriceMinor(-500, 1), 0);
});

test('resolveAutoTurnOnAt computes expected preset timestamps', () => {
  const now = new Date('2027-01-01T05:00:00.000Z'); // 10:30 IST
  assert.equal(resolveAutoTurnOnAt('MANUAL', now), null);
  assert.equal(resolveAutoTurnOnAt('30M', now), '2027-01-01T05:30:00.000Z');
  assert.equal(resolveAutoTurnOnAt('1H', now), '2027-01-01T06:00:00.000Z');
  assert.equal(resolveAutoTurnOnAt('EOD', now, { dayCutoffHour: 4 }), '2027-01-01T22:30:00.000Z'); // 04:00 IST next day
  assert.equal(resolveAutoTurnOnAt('TOMORROW', now), '2027-01-02T00:30:00.000Z'); // 06:00 IST next day
  assert.equal(resolveAutoTurnOnAt('CUSTOM', now, { customIso: '2027-01-01T08:00:00.000Z' }), '2027-01-01T08:00:00.000Z');
  assert.equal(resolveAutoTurnOnAt('CUSTOM', now, { customIso: '2026-12-31T08:00:00.000Z' }), null);
});

test('isWindowsActiveAt evaluates normal and overnight IST windows', () => {
  // 2027-01-01 05:00 UTC = Friday 10:30 IST (ISO weekday 5)
  const friMorning = new Date('2027-01-01T05:00:00.000Z');
  assert.equal(isWindowsActiveAt([], friMorning), true);
  assert.equal(isWindowsActiveAt([{ days: [5], start: '07:00', end: '11:30' }], friMorning), true);
  assert.equal(isWindowsActiveAt([{ days: [1, 2], start: '07:00', end: '11:30' }], friMorning), false);
  // 2027-01-01 20:00 UTC = Saturday 01:30 IST (prev day = Friday = 5)
  const satNight = new Date('2027-01-01T20:00:00.000Z');
  assert.equal(isWindowsActiveAt([{ days: [5], start: '22:00', end: '02:00' }], satNight), true);
  assert.equal(isWindowsActiveAt([{ days: [6], start: '22:00', end: '02:00' }], satNight), false);
});

test('getPgUniqueViolationMessage maps known unique constraints cleanly', () => {
  assert.equal(getPgUniqueViolationMessage({ code: '23503' }), null);
  assert.match(
    getPgUniqueViolationMessage({ code: '23505', constraint: 'idx_menu_items_outlet_short_code' }) ?? '',
    /short code/i,
  );
  assert.match(
    getPgUniqueViolationMessage({ cause: { code: '23505', constraint: 'idx_menu_items_outlet_barcode' } }) ?? '',
    /barcode/i,
  );
  assert.match(
    getPgUniqueViolationMessage({ code: '23505', constraint: 'idx_menu_schedules_outlet_lower_name' }) ?? '',
    /schedule/i,
  );
  assert.match(
    getPgUniqueViolationMessage({ code: '23505', constraint: 'idx_variation_templates_outlet_dept_name' }) ?? '',
    /variation template/i,
  );
});
