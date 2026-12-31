import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ROLE_PRESETS,
  POS_PERMISSION_CODES,
  isValidPermission,
  findEscalatedPermissions,
} from '../src/lib/permissions.ts';
import { filterPosPermissions, buildStaffSyncBundle } from '../src/lib/station/bundles/staff.ts';

test('all role presets contain only valid permission codes and obey Web/POS separation', () => {
  for (const preset of ROLE_PRESETS) {
    for (const code of preset.permissions) {
      assert.ok(isValidPermission(code), `Invalid permission ${code} in preset ${preset.id}`);
    }
  }

  const accountant = ROLE_PRESETS.find((p) => p.id === 'accountant');
  assert.ok(accountant);
  assert.ok(accountant.permissions.includes('web.access'));
  assert.ok(!accountant.permissions.includes('pos.access'));

  for (const id of ['biller', 'captain', 'chef']) {
    const preset = ROLE_PRESETS.find((p) => p.id === id);
    assert.ok(preset, `Missing preset ${id}`);
    assert.ok(preset.permissions.includes('pos.access'));
    assert.ok(!preset.permissions.includes('web.access'));
  }
});

test('filterPosPermissions enforces strict hash-sync minimization gate', () => {
  const owner = filterPosPermissions(true, []);
  assert.equal(owner.hasPosAccess, true);
  assert.equal(owner.posPermissions.length, POS_PERMISSION_CODES.length);

  const webOnly = filterPosPermissions(false, ['web.access', 'web.reports.view', 'web.audit.view']);
  assert.equal(webOnly.hasPosAccess, false);
  assert.deepEqual(webOnly.posPermissions, []);

  // Even if stray POS perms exist without `pos.access`, gate stays closed
  const missingGate = filterPosPermissions(false, ['web.access', 'pos.order']);
  assert.equal(missingGate.hasPosAccess, false);

  const cashier = filterPosPermissions(false, ['pos.access', 'pos.order', 'pos.settle', 'web.overview.view']);
  assert.equal(cashier.hasPosAccess, true);
  assert.deepEqual(cashier.posPermissions, ['pos.order', 'pos.settle']);
});

test('buildStaffSyncBundle omits web-only user password hashes and always includes immutable owner', () => {
  const bundle = buildStaffSyncBundle(
    {
      id: 'owner-uuid',
      username: 'owner',
      fullName: 'Tenant Owner',
      password: '$argon2id$owner-hash',
      updatedAt: new Date('2026-12-01T00:00:00Z'),
    },
    [
      {
        accessId: 'acc-acct',
        userId: 'user-acct',
        username: 'accountant1',
        fullName: 'Demo Accountant',
        password: '$argon2id$SECRET-WEB-ONLY-HASH',
        title: 'Accountant',
        maxDiscountBps: 0,
        maxVoidMinor: 0,
        version: 1,
        permissions: ['web.access', 'web.reports.view'],
      },
      {
        accessId: 'acc-biller',
        userId: 'user-biller',
        username: 'biller1',
        fullName: 'Demo Biller',
        password: '$argon2id$biller-hash',
        title: 'Biller',
        maxDiscountBps: 1000,
        maxVoidMinor: 0,
        version: 2,
        permissions: ['pos.access', 'pos.order', 'pos.settle'],
      },
    ],
  );
  const serialized = JSON.stringify(bundle);

  // Accountant's password hash must NEVER appear anywhere in the POS sync payload
  assert.ok(!serialized.includes('SECRET-WEB-ONLY-HASH'));
  assert.ok(!serialized.includes('user-acct'));
  assert.ok(!serialized.includes('acc-acct'));

  // Owner & POS-enabled biller ARE included with exact expected flags
  assert.equal(bundle.staff.length, 2);
  assert.equal(bundle.roles.length, 2);
  assert.equal(bundle.staff[0]!.username, 'owner');
  assert.equal(bundle.roles[0]!.is_owner_role, true);
  assert.equal(bundle.staff[1]!.username, 'biller1');
  assert.deepEqual(bundle.roles[1]!.permissions, ['pos.order', 'pos.settle']);
});

test('non-owner cannot escalate permissions on an outlet', () => {
  assert.deepEqual(
    findEscalatedPermissions(false, ['web.access', 'web.staff.manage'], ['web.access', 'pos.refund']),
    ['pos.refund'],
  );
  assert.deepEqual(
    findEscalatedPermissions(true, [], ['pos.refund', 'web.settings.manage']),
    [],
  );
});
