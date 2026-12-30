import { createHash, randomBytes } from 'node:crypto';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateUserCode(): string {
  const bytes = randomBytes(6);
  let chars = '';
  for (let i = 0; i < 6; i++) {
    chars += ALPHABET[bytes[i]! & 0x1f];
  }
  return `${chars.slice(0, 3)}-${chars.slice(3, 6)}`;
}

export function generatePollSecret(): string {
  return `rps_${randomBytes(32).toString('base64url')}`;
}

export function normalizeUserCode(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
}

export function isValidUserCodeFormat(raw: string): boolean {
  const norm = normalizeUserCode(raw);
  if (norm.length !== 6) return false;
  for (let i = 0; i < norm.length; i++) {
    if (!ALPHABET.includes(norm[i]!)) return false;
  }
  return true;
}

export function codePrefix(raw: string): string {
  return normalizeUserCode(raw).slice(0, 3);
}

export function hashUserCode(raw: string): string {
  return createHash('sha256').update(normalizeUserCode(raw), 'utf8').digest('hex');
}

export function hashPollSecret(raw: string): string {
  return createHash('sha256').update(raw.trim(), 'utf8').digest('hex');
}

export function maskUserCode(raw: string): string {
  const norm = normalizeUserCode(raw);
  if (norm.length < 3) return '***';
  return `${norm.slice(0, 3)}-***`;
}
