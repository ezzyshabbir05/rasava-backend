import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
} from 'node:crypto';

/** ASN.1 DER prefixes for raw 32-byte Ed25519 keys (matching Rust ed25519_dalek format). */
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export interface LeaseHeader {
  alg: 'EdDSA';
  typ: 'RASAVA-LEASE';
  kid: string;
}

export type LicenseStatus =
  | 'PENDING_ACTIVATION'
  | 'ACTIVE'
  | 'GRACE_PERIOD'
  | 'EXPIRED'
  | 'SUSPENDED'
  | 'CANCELLED';

export interface LicenseLeaseClaims {
  iss: string;
  station_id: string;
  station_code: string;
  tenant_id: string;
  outlet_id: string;
  status: LicenseStatus;
  plan_code: string | null;
  plan_name: string | null;
  valid_until_utc: number;
  grace_until_utc: number;
  license_version: number;
  issued_at_utc: number;
  refresh_after_utc: number;
}

export function generateUuidV7(): string {
  const bytes = randomBytes(16);
  const ts = BigInt(Date.now());
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function base64UrlEncode(data: Buffer | string): string {
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  return buf.toString('base64url');
}

export function base64UrlDecode(b64: string): Buffer {
  return Buffer.from(b64.trim(), 'base64url');
}

/** Generates a new Ed25519 keypair encoded as raw 32-byte URL-safe base64 (no padding). */
export function generateEd25519KeypairB64(): { privB64: string; pubB64: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' });
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  return {
    privB64: pkcs8.subarray(pkcs8.length - 32).toString('base64url'),
    pubB64: spki.subarray(spki.length - 32).toString('base64url'),
  };
}

export function signingKeyFromB64(b64: string): KeyObject {
  const raw = base64UrlDecode(b64);
  if (raw.length !== 32) {
    throw new Error('Ed25519 private key must be 32 bytes');
  }
  const der = Buffer.concat([ED25519_PKCS8_PREFIX, raw]);
  return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}

export function publicKeyFromRawB64(b64: string): KeyObject {
  const raw = base64UrlDecode(b64);
  if (raw.length !== 32) {
    throw new Error('Ed25519 public key must be 32 bytes');
  }
  const der = Buffer.concat([ED25519_SPKI_PREFIX, raw]);
  return createPublicKey({ key: der, format: 'der', type: 'spki' });
}

export function rawPublicKeyB64FromPrivate(privateKey: KeyObject): string {
  const spki = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  return spki.subarray(spki.length - 32).toString('base64url');
}

export function signLicenseLease(
  signingKey: KeyObject,
  kid: string,
  claims: LicenseLeaseClaims,
): string {
  const header: LeaseHeader = { alg: 'EdDSA', typ: 'RASAVA-LEASE', kid };
  const hB64 = base64UrlEncode(JSON.stringify(header));
  const pB64 = base64UrlEncode(JSON.stringify(claims));
  const input = `${hB64}.${pB64}`;
  const sig = cryptoSign(null, Buffer.from(input, 'utf8'), signingKey);
  return `${input}.${base64UrlEncode(sig)}`;
}

export function verifyLicenseLease(
  token: string,
  trustedKeys: Map<string, KeyObject>,
): { header: LeaseHeader; claims: LicenseLeaseClaims } {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Malformed lease token');
  const [hB64, pB64, sB64] = parts as [string, string, string];
  const header = JSON.parse(base64UrlDecode(hB64).toString('utf8')) as LeaseHeader;
  if (header.alg !== 'EdDSA' || header.typ !== 'RASAVA-LEASE') {
    throw new Error('Unsupported lease algorithm or type');
  }
  const pubKey = trustedKeys.get(header.kid);
  if (!pubKey) throw new Error(`Unknown lease key ID: ${header.kid}`);
  const sig = base64UrlDecode(sB64);
  if (sig.length !== 64) throw new Error('Invalid Ed25519 signature length');
  const ok = cryptoVerify(null, Buffer.from(`${hB64}.${pB64}`, 'utf8'), pubKey, sig);
  if (!ok) throw new Error('Invalid Ed25519 signature');
  const claims = JSON.parse(base64UrlDecode(pB64).toString('utf8')) as LicenseLeaseClaims;
  return { header, claims };
}

export function hashTokenSha256(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function generateOpaqueToken(): string {
  return randomBytes(32).toString('base64url');
}

export function generateDeviceToken(): { raw: string; hash: string } {
  const raw = `rms_${generateOpaqueToken()}`;
  return { raw, hash: hashTokenSha256(raw) };
}

export function verifyEd25519Signature(
  storedPubkeyB64: string,
  message: string,
  sigB64: string,
): boolean {
  const pubKey = publicKeyFromRawB64(storedPubkeyB64);
  const sig = base64UrlDecode(sigB64);
  if (sig.length !== 64) return false;
  return cryptoVerify(null, Buffer.from(message, 'utf8'), pubKey, sig);
}

export function signRawEd25519(privateKey: KeyObject, message: string): string {
  return cryptoSign(null, Buffer.from(message, 'utf8'), privateKey).toString('base64url');
}
