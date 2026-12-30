import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateEd25519KeypairB64,
  generateUuidV7,
  publicKeyFromRawB64,
  rawPublicKeyB64FromPrivate,
  signLicenseLease,
  signingKeyFromB64,
  signRawEd25519,
  verifyEd25519Signature,
  verifyLicenseLease,
  type LicenseLeaseClaims,
} from '../src/lib/station/crypto.ts';
import { checkProtocolCompat, StationError } from '../src/lib/station/protocol.ts';
import {
  codePrefix,
  generatePollSecret,
  generateUserCode,
  hashPollSecret,
  hashUserCode,
  isValidUserCodeFormat,
  maskUserCode,
} from '../src/lib/station/pairing-code.ts';
import {
  gstCgstSgstSplit,
  indiaFyCode,
  indiaFyShort,
  validateGstin,
} from '../src/lib/station/india.ts';
import { activeTaxSlabsOn, defaultIndiaRules, splitTaxByComponents } from '../src/lib/station/rules.ts';
import { evaluateAppUpdate } from '../src/lib/station/licensing.ts';
import { filterPosPermissions } from '../src/lib/station/bundles/staff.ts';
import { ledgerBalanceDelta, parseTs, parseUuid } from '../src/lib/station/pos-sync.ts';

test('Ed25519 raw 32-byte key wrapping parses pinned POS Desktop key', () => {
  const pinned = 'HMkDdrEMLmEJdtv1o_u0fi5z0aw433KGssrTWqK0GtY';
  const pubKey = publicKeyFromRawB64(pinned);
  assert.equal(pubKey.asymmetricKeyType, 'ed25519');
});

test('Ed25519 lease JWT signs, verifies, detects tampering, and supports rotation', () => {
  const kp1 = generateEd25519KeypairB64();
  const kp2 = generateEd25519KeypairB64();
  const sk1 = signingKeyFromB64(kp1.privB64);
  assert.equal(rawPublicKeyB64FromPrivate(sk1), kp1.pubB64);

  const claims: LicenseLeaseClaims = {
    iss: 'https://app.rasava.in',
    station_id: generateUuidV7(),
    station_code: 'MS-OUT001',
    tenant_id: generateUuidV7(),
    outlet_id: generateUuidV7(),
    status: 'ACTIVE',
    plan_code: 'YEARLY',
    plan_name: 'Yearly Plan',
    valid_until_utc: 2_000_000_000,
    grace_until_utc: 2_000_604_800,
    license_version: 2,
    issued_at_utc: 1_800_000_000,
    refresh_after_utc: 1_800_021_600,
  };

  const token = signLicenseLease(sk1, 'k1', claims);
  const rotatedKeys = new Map([
    ['k1', publicKeyFromRawB64(kp1.pubB64)],
    ['k2', publicKeyFromRawB64(kp2.pubB64)],
  ]);

  const { header, claims: verified } = verifyLicenseLease(token, rotatedKeys);
  assert.equal(header.kid, 'k1');
  assert.equal(verified.iss, 'https://app.rasava.in');
  assert.equal(verified.outlet_id, claims.outlet_id);

  // Tamper payload
  const parts = token.split('.');
  const tampered = Buffer.from(
    JSON.stringify({ ...claims, valid_until_utc: claims.valid_until_utc + 86_400 }),
  ).toString('base64url');
  assert.throws(() => verifyLicenseLease(`${parts[0]}.${tampered}.${parts[2]}`, rotatedKeys));
});

test('Ed25519 Proof-of-Possession signature verifies and rejects wrong message', () => {
  const kp = generateEd25519KeypairB64();
  const sk = signingKeyFromB64(kp.privB64);
  const stationId = generateUuidV7();
  const ts = 1_800_000_000;
  const sig = signRawEd25519(sk, `${ts}.${stationId}`);
  assert.equal(verifyEd25519Signature(kp.pubB64, `${ts}.${stationId}`, sig), true);
  assert.equal(verifyEd25519Signature(kp.pubB64, `${ts}.${generateUuidV7()}`, sig), false);
});

test('protocol compat negotiates down and rejects proto < 1 with 426', () => {
  const ok = checkProtocolCompat(new Headers({ 'x-rasava-protocol': '2', 'x-rasava-app-version': '0.1.0' }));
  assert.equal(ok.negotiatedProto, 1);
  assert.equal(ok.serverIsOlder, true);
  assert.equal(ok.clientAppVersion, '0.1.0');

  assert.throws(
    () => checkProtocolCompat(new Headers({ 'x-rasava-protocol': '0' })),
    (err: unknown) => err instanceof StationError && err.status === 426 && err.code === 'PROTOCOL_UPGRADE_REQUIRED',
  );
});

test('pairing code helpers validate format, hash consistently, and mask cleanly', () => {
  const code = generateUserCode();
  assert.equal(code.length, 7);
  assert.equal(code[3], '-');
  assert.equal(isValidUserCodeFormat(code), true);
  assert.equal(hashUserCode(code), hashUserCode(code.toLowerCase().replace('-', ' ')));
  assert.equal(maskUserCode(code).endsWith('-***'), true);
  assert.equal(isValidUserCodeFormat('0BC-DEF'), false);
  assert.equal(isValidUserCodeFormat('OBC-DEF'), false);
  assert.equal(codePrefix('ab-cdef'), 'ABC');

  const s1 = generatePollSecret();
  assert.equal(s1.startsWith('rps_'), true);
  assert.equal(hashPollSecret(s1).length, 64);
});

test('india GSTIN checksum, FY boundary in IST, and remainder-safe tax splitting', () => {
  const base = '29ABCDE1234F1Z';
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let sum = 0;
  for (let i = 0; i < base.length; i++) {
    const v = chars.indexOf(base[i]!);
    const p = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  const check = chars[(36 - (sum % 36)) % 36]!;
  assert.equal(validateGstin(`${base}${check}`.toLowerCase()), `${base}${check}`);
  assert.equal(validateGstin(`${base}${check === '0' ? '1' : '0'}`), null);

  assert.equal(indiaFyCode(new Date('2026-03-31T19:00:00Z')), 'FY2627');
  assert.equal(indiaFyShort(new Date('2026-03-31T19:00:00Z')), '2627');
  assert.equal(indiaFyCode(new Date('2026-03-31T18:00:00Z')), 'FY2526');

  assert.deepEqual(gstCgstSgstSplit(101), [50, 51]);
  const split = splitTaxByComponents(101, 500, [
    { code: 'CGST', name: 'CGST', share_bps: 5000 },
    { code: 'SGST', name: 'SGST', share_bps: 5000 },
  ]);
  assert.equal(split[0]!.amountMinor + split[1]!.amountMinor, 101);
  assert.ok(activeTaxSlabsOn(defaultIndiaRules(), '2026-12-30').length >= 5);
});

test('semver update check, staff POS perm filter, and pos-sync helpers', () => {
  assert.equal(evaluateAppUpdate('0.2.0', '0.1.0', '0.2.0').status, 'OK');
  assert.equal(evaluateAppUpdate('0.1.5', '0.1.0', '0.2.0').status, 'RECOMMENDED');
  assert.equal(evaluateAppUpdate('0.0.9', '0.1.0', '0.2.0').status, 'REQUIRED');

  const owner = filterPosPermissions(true, []);
  assert.equal(owner.hasPosAccess, true);
  assert.equal(owner.posPermissions.length, 17);

  const webOnly = filterPosPermissions(false, ['web.access', 'web.reports.view']);
  assert.equal(webOnly.hasPosAccess, false);
  assert.deepEqual(webOnly.posPermissions, []);

  const cashier = filterPosPermissions(false, ['pos.access', 'pos.order', 'pos.settle', 'web.access']);
  assert.equal(cashier.hasPosAccess, true);
  assert.deepEqual(cashier.posPermissions, ['pos.order', 'pos.settle']);

  assert.equal(ledgerBalanceDelta('DEBIT_SALE', 50_000), 50_000);
  assert.equal(ledgerBalanceDelta('CREDIT_PAYMENT', 20_000), -20_000);
  assert.equal(parseTs(1_800_000_000).getTime(), 1_800_000_000_000);
  assert.equal(parseTs('2026-12-26T10:00:00Z').toISOString(), '2026-12-26T10:00:00.000Z');
  assert.throws(() => parseTs('not-a-timestamp'));
  const id = generateUuidV7();
  assert.equal(parseUuid(id), id);
  assert.equal(parseUuid('bad'), null);
});
