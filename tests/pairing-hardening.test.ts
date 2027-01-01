import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  codePrefix,
  generatePollSecret,
  generateUserCode,
  hashPollSecret,
  hashUserCode,
} from '../src/lib/station/pairing-code.ts';

describe('pairing hardening & LAN Ed25519 challenge verification', () => {
  it('generates high-entropy poll secrets and unambiguous 6-char codes', () => {
    const code = generateUserCode();
    assert.match(code, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{3}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{3}$/);
    assert.equal(codePrefix(code).length, 3);
    assert.equal(hashUserCode(code.toLowerCase().replace('-', '')), hashUserCode(code));

    const s1 = generatePollSecret();
    const s2 = generatePollSecret();
    assert.ok(s1.startsWith('rps_'));
    assert.ok(s1.length >= 47);
    assert.notEqual(s1, s2);
    assert.notEqual(hashPollSecret(s1), hashPollSecret(s2));
  });

  it('verifies Primary LAN Ed25519 challenge signatures and rejects spoofed station/nonce', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const spkiDer = publicKey.export({ format: 'der', type: 'spki' });
    const rawPubB64 = spkiDer.subarray(spkiDer.length - 32).toString('base64');

    const stationCode = 'STN-01';
    const nonce = crypto.randomBytes(16).toString('hex');
    const msg = Buffer.from(`rasava-lan-v1:${stationCode}:${nonce}`, 'utf8');
    const sigB64 = crypto.sign(null, msg, privateKey).toString('base64');

    const verify = (sc: string, pubB64: string, n: string, s: string) => {
      const rawPub = Buffer.from(pubB64, 'base64');
      if (rawPub.length !== 32) return false;
      const prefix = Buffer.from('302a300506032b6570032100', 'hex');
      const key = crypto.createPublicKey({ key: Buffer.concat([prefix, rawPub]), format: 'der', type: 'spki' });
      return crypto.verify(null, Buffer.from(`rasava-lan-v1:${sc}:${n}`, 'utf8'), key, Buffer.from(s, 'base64'));
    };

    assert.equal(verify(stationCode, rawPubB64, nonce, sigB64), true);
    assert.equal(verify('STN-99', rawPubB64, nonce, sigB64), false);
    assert.equal(verify(stationCode, rawPubB64, 'tamperednonce123', sigB64), false);

    const otherKey = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' });
    assert.equal(verify(stationCode, otherKey.subarray(otherKey.length - 32).toString('base64'), nonce, sigB64), false);
  });
});
