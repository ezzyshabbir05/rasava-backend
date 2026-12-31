export type LicenseStatus =
  | 'PENDING_ACTIVATION'
  | 'ACTIVE'
  | 'GRACE_PERIOD'
  | 'EXPIRED'
  | 'SUSPENDED'
  | 'CANCELLED';

export function formatINR(paise: number | bigint | null | undefined): string {
  if (paise == null) return '₹0';
  const rupees = Number(paise) / 100;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: rupees % 1 === 0 ? 0 : 2,
    maximumFractionDigits: rupees % 1 === 0 ? 0 : 2,
  }).format(rupees);
}

export function formatISTDate(value: Date | string | null | undefined): string {
  if (!value) return '—';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

export function formatISTDateTime(value: Date | string | null | undefined): string {
  if (!value) return '—';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(d);
}

export function formatQty(thousandths: number | bigint | null | undefined, unit?: string): string {
  if (thousandths == null) return unit ? `0 ${unit}` : '0';
  const val = Number(thousandths) / 1000;
  const formatted = Number.isInteger(val) ? String(val) : val.toFixed(3).replace(/\.?0+$/, '');
  return unit ? `${formatted} ${unit}` : formatted;
}

export function licenseStatusLabel(status: string): string {
  switch (status) {
    case 'ACTIVE':
      return 'Active';
    case 'PENDING_ACTIVATION':
      return 'Pending Activation';
    case 'GRACE_PERIOD':
      return 'Grace Period';
    case 'EXPIRED':
      return 'Expired';
    case 'SUSPENDED':
      return 'Suspended';
    case 'CANCELLED':
      return 'Cancelled';
    default:
      return status;
  }
}

export function normalizePairingCode(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 6);
}

export function formatPairingCode(raw: string): string {
  const clean = normalizePairingCode(raw);
  if (clean.length <= 3) return clean;
  return `${clean.slice(0, 3)}-${clean.slice(3)}`;
}

export function parsePaiseFromRupees(raw: string | number | null | undefined): number {
  const num = typeof raw === 'number' ? raw : Number.parseFloat(String(raw ?? '').replace(/[^0-9.-]/g, ''));
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
}

export function parseBpsFromPercent(raw: string | number | null | undefined): number {
  const num = typeof raw === 'number' ? raw : Number.parseFloat(String(raw ?? '').replace(/[^0-9.-]/g, ''));
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
}
