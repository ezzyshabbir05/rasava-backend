const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

export const VALID_GST_SLABS = [0, 500, 1200, 1800, 2800] as const;

export function todayIstDateString(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function istDateFromUnixSecs(unixSecs: number): string {
  return todayIstDateString(new Date(unixSecs * 1000));
}

export function gstCgstSgstSplit(taxMinor: number): [number, number] {
  const cgst = Math.trunc(taxMinor / 2);
  const sgst = taxMinor - cgst;
  return [cgst, sgst];
}

export function indiaFyCode(atUtc: Date): string {
  const ist = new Date(atUtc.getTime() + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth() + 1;
  const startYear = month >= 4 ? year : year - 1;
  const endYear = startYear + 1;
  return `FY${String(startYear % 100).padStart(2, '0')}${String(endYear % 100).padStart(2, '0')}`;
}

const VALID_STATE_CODES = new Set([
  '01','02','03','04','05','06','07','08','09','10','11','12','13','14','15','16','17','18',
  '19','20','21','22','23','24','26','27','28','29','30','31','32','33','34','35','36','37',
  '38','97',
]);
const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export function validateGstin(raw: string): string | null {
  const s = raw.trim().toUpperCase();
  if (s.length !== 15) return null;
  if (!VALID_STATE_CODES.has(s.slice(0, 2))) return null;
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(s.slice(2, 12))) return null;
  if (!/^[1-9A-Z]$/.test(s[12]!)) return null;
  if (s[13] !== 'Z') return null;

  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const val = GSTIN_CHARS.indexOf(s[i]!);
    if (val < 0) return null;
    const prod = val * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(prod / 36) + (prod % 36);
  }
  const expected = GSTIN_CHARS[(36 - (sum % 36)) % 36];
  return s[14] === expected ? s : null;
}

export function indiaFyShort(atUtc: Date): string {
  const ist = new Date(atUtc.getTime() + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth() + 1;
  const startYear = month >= 4 ? year : year - 1;
  const endYear = startYear + 1;
  return `${String(startYear % 100).padStart(2, '0')}${String(endYear % 100).padStart(2, '0')}`;
}
