export const SYNTHETIC_EMAIL_DOMAIN = 'staff.internal.rasava';

const USERNAME_REGEX = /^[a-z0-9][a-z0-9._-]{1,49}$/;
const UPI_REGEX = /^[a-zA-Z0-9.\-_]{2,}@[a-zA-Z]{2,}$/;
const GSTIN_REGEX = /^[0-9A-Z]{15}$/;
const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const FSSAI_REGEX = /^[0-9]{14}$/;
const PINCODE_REGEX = /^[0-9]{6}$/;
const POS_PIN_REGEX = /^[0-9]{6}$/;

export function normalizeUsername(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 48);
}

export function isValidUsername(raw: string): boolean {
  return USERNAME_REGEX.test(raw.trim().toLowerCase());
}

/** Builds a deterministic non-routable email for POS-only staff without a real email address. */
export function buildSyntheticEmail(username: string): string {
  const clean = normalizeUsername(username);
  return `${clean}@${SYNTHETIC_EMAIL_DOMAIN}`;
}

export function isSyntheticEmail(email: string): boolean {
  return email.trim().toLowerCase().endsWith(`@${SYNTHETIC_EMAIL_DOMAIN}`);
}

/** Generates a clean username candidate from an email prefix or full name. */
export function deriveUsernameBase(emailOrName: string): string {
  const prefix = emailOrName.includes('@') ? emailOrName.split('@')[0]! : emailOrName;
  const normalized = normalizeUsername(prefix);
  if (normalized.length >= 3) return normalized.slice(0, 32);
  return `user_${normalized || 'staff'}`;
}

export function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  if (digits.length >= 10 && digits.length <= 15) return `+${digits}`;
  return null;
}

export function isValidUpiVpa(raw: string): boolean {
  return UPI_REGEX.test(raw.trim());
}

export function isValidGstin(raw: string): boolean {
  const s = raw.trim().toUpperCase();
  return GSTIN_REGEX.test(s);
}

export function isValidPan(raw: string): boolean {
  return PAN_REGEX.test(raw.trim().toUpperCase());
}

export function isValidFssai(raw: string): boolean {
  return FSSAI_REGEX.test(raw.trim());
}

export function isValidPincode(raw: string): boolean {
  return PINCODE_REGEX.test(raw.trim());
}

/** Validates a strictly 6-digit numeric POS PIN. Never checks uniqueness across users. */
export function isValidPosPin(raw: string): boolean {
  return POS_PIN_REGEX.test(raw.trim());
}

export function isValidPairingCode(raw: string): boolean {
  const clean = raw.replace(/[\s-]/g, '').toUpperCase();
  return /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(clean);
}

export function csvEscape(value: unknown): string {
  const raw = value == null ? '' : String(value);
  // Neutralize CSV formula injection (Excel/Sheets)
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}
