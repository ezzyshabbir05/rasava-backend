import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findEscalatedPermissions,
  hasPermission,
  normalizeAndValidatePermissions,
} from '../src/lib/permissions.ts';
import {
  buildSyntheticEmail,
  csvEscape,
  deriveUsernameBase,
  isSyntheticEmail,
  isValidPairingCode,
  isValidUpiVpa,
  isValidUsername,
  normalizeUsername,
} from '../src/lib/validators.ts';
import { formatPairingCode, parseBpsFromPercent, parsePaiseFromRupees } from '../src/lib/format.ts';

test('permission validation deduplicates and rejects unknown codes', () => {
  const ok = normalizeAndValidatePermissions(['WEB.ACCESS', 'web.access', 'pos.order']);
  assert.deepEqual(ok, { ok: true, permissions: ['web.access', 'pos.order'] });

  const bad = normalizeAndValidatePermissions(['pos.order', 'bogus.perm']);
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.deepEqual(bad.invalid, ['bogus.perm']);
  }
});

test('non-owners cannot escalate beyond their own permissions', () => {
  assert.deepEqual(
    findEscalatedPermissions(false, ['pos.access', 'pos.order'], ['pos.order', 'web.access']),
    ['web.access'],
  );
  assert.deepEqual(
    findEscalatedPermissions(true, [], ['web.access', 'web.staff.manage']),
    [],
  );
  assert.equal(hasPermission(true, [], 'web.staff.manage'), true);
  assert.equal(hasPermission(false, ['pos.access'], 'web.access'), false);
});

test('synthetic email and username helpers work consistently', () => {
  assert.equal(normalizeUsername('  Rahul Sharma! '), 'rahul_sharma');
  assert.equal(isValidUsername('rahul.main'), true);
  assert.equal(isValidUsername('A'), false);

  const synth = buildSyntheticEmail('Rahul Main');
  assert.equal(synth, 'rahul_main@staff.internal.rasava');
  assert.equal(isSyntheticEmail(synth), true);
  assert.equal(isSyntheticEmail('owner@rasava.in'), false);
  assert.equal(deriveUsernameBase('Aarav.Patel@rasava.in'), 'aarav.patel');
});

test('pairing code, UPI, money, and CSV escaping helpers', () => {
  assert.equal(isValidPairingCode('ABC-DEF'), true);
  assert.equal(isValidPairingCode('0O1-III'), false);
  assert.equal(formatPairingCode('abcdef'), 'ABC-DEF');
  assert.equal(isValidUpiVpa('rasava@okhdfcbank'), true);
  assert.equal(isValidUpiVpa('bad-upi'), false);
  assert.equal(parsePaiseFromRupees('149.50'), 14950);
  assert.equal(parseBpsFromPercent('12.5'), 1250);
  assert.equal(csvEscape('=SUM(A1:A2)'), "'=SUM(A1:A2)");
});
