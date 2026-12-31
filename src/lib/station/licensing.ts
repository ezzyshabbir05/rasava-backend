import { eq } from 'drizzle-orm';
import type { DbOrTx } from '../../db/index.ts';
import { licensePlans, outletLicenses, outlets } from '../../db/schema/index.ts';
import { signLicenseLease, type LicenseStatus } from './crypto.ts';
import type { StationConfig } from './env.ts';

export interface OutletSnapshot {
  outlet_id: string;
  tenant_id: string;
  outlet_code: string;
  trade_name: string;
  legal_name: string;
  gstin: string | null;
  gst_state_code: string | null;
  fssai_number: string | null;
  address_line1: string;
  city: string;
  state_name: string;
  pincode: string;
  phone: string;
  day_cutoff_hour: number;
}

export interface LicenseSummary {
  id: string;
  status: LicenseStatus;
  stored_status: LicenseStatus;
  allows_pos_access: boolean;
  plan_id: string | null;
  plan_code: string | null;
  plan_name: string | null;
  price_minor: number | null;
  duration_days: number | null;
  starts_at: string | null;
  valid_until: string | null;
  grace_until: string | null;
  days_remaining: number;
  license_version: number;
  suspended_reason: string | null;
}

export function parseLicenseStatus(s: string): LicenseStatus {
  switch (s) {
    case 'ACTIVE':
    case 'GRACE_PERIOD':
    case 'EXPIRED':
    case 'SUSPENDED':
    case 'CANCELLED':
      return s;
    default:
      return 'PENDING_ACTIVATION';
  }
}

export function deriveEffectiveStatus(
  stored: LicenseStatus,
  validUntil: Date | null,
  graceUntil: Date | null,
  now: Date,
): LicenseStatus {
  if (stored === 'PENDING_ACTIVATION' || stored === 'SUSPENDED' || stored === 'CANCELLED') {
    return stored;
  }
  if (!validUntil || !graceUntil) return 'PENDING_ACTIVATION';
  const nowMs = now.getTime();
  if (nowMs <= validUntil.getTime()) return 'ACTIVE';
  if (nowMs <= graceUntil.getTime()) return 'GRACE_PERIOD';
  return 'EXPIRED';
}

export function remainingDays(validUntil: Date | null, now: Date): number {
  if (!validUntil || validUntil.getTime() <= now.getTime()) return 0;
  const secs = Math.floor((validUntil.getTime() - now.getTime()) / 1000);
  return Math.floor((secs + 86_399) / 86_400);
}

export async function fetchOutletLicense(
  tx: DbOrTx,
  outletId: string,
  now: Date,
): Promise<LicenseSummary> {
  const [row] = await tx
    .select({
      outletLicenseId: outletLicenses.id,
      statusText: outletLicenses.status,
      planId: outletLicenses.planId,
      planCode: licensePlans.code,
      planName: licensePlans.name,
      priceMinor: licensePlans.priceMinor,
      durationDays: licensePlans.durationDays,
      startsAt: outletLicenses.startsAt,
      validUntil: outletLicenses.validUntil,
      graceUntil: outletLicenses.graceUntil,
      licenseVersion: outletLicenses.licenseVersion,
      suspendedReason: outletLicenses.suspendedReason,
    })
    .from(outletLicenses)
    .leftJoin(licensePlans, eq(licensePlans.id, outletLicenses.planId))
    .where(eq(outletLicenses.outletId, outletId))
    .limit(1);

  if (!row) throw new Error('Outlet license row not found');

  const stored = parseLicenseStatus(row.statusText);
  const validUntil = row.validUntil ? new Date(row.validUntil) : null;
  const graceUntil = row.graceUntil ? new Date(row.graceUntil) : null;
  const effective = deriveEffectiveStatus(stored, validUntil, graceUntil, now);

  return {
    id: row.outletLicenseId,
    status: effective,
    stored_status: stored,
    allows_pos_access: effective === 'ACTIVE' || effective === 'GRACE_PERIOD',
    plan_id: row.planId,
    plan_code: row.planCode,
    plan_name: row.planName,
    price_minor: row.priceMinor !== null && row.priceMinor !== undefined ? Number(row.priceMinor) : null,
    duration_days: row.durationDays,
    starts_at: row.startsAt ? new Date(row.startsAt).toISOString() : null,
    valid_until: validUntil ? validUntil.toISOString() : null,
    grace_until: graceUntil ? graceUntil.toISOString() : null,
    days_remaining: remainingDays(validUntil, now),
    license_version: Number(row.licenseVersion),
    suspended_reason: row.suspendedReason,
  };
}

export function issueSignedLease(
  cfg: StationConfig,
  stationId: string,
  stationCode: string,
  tenantId: string,
  outletId: string,
  summary: LicenseSummary,
  now: Date,
): string {
  const nowUnix = Math.floor(now.getTime() / 1000);
  return signLicenseLease(cfg.licenseSigningKey, cfg.licenseSigningKid, {
    iss: cfg.publicAppUrl,
    station_id: stationId,
    station_code: stationCode,
    tenant_id: tenantId,
    outlet_id: outletId,
    status: summary.status,
    plan_code: summary.plan_code,
    plan_name: summary.plan_name,
    valid_until_utc: summary.valid_until ? Math.floor(new Date(summary.valid_until).getTime() / 1000) : 0,
    grace_until_utc: summary.grace_until ? Math.floor(new Date(summary.grace_until).getTime() / 1000) : 0,
    license_version: summary.license_version,
    issued_at_utc: nowUnix,
    refresh_after_utc: nowUnix + 6 * 3600,
  });
}

export async function loadOutletSnapshot(
  tx: DbOrTx,
  outletId: string,
): Promise<OutletSnapshot> {
  const [row] = await tx
    .select({
      id: outlets.id,
      tenantId: outlets.tenantId,
      outletCode: outlets.outletCode,
      tradeName: outlets.tradeName,
      legalName: outlets.legalName,
      gstin: outlets.gstin,
      gstStateCode: outlets.gstStateCode,
      fssaiNumber: outlets.fssaiNumber,
      addressLine1: outlets.addressLine1,
      city: outlets.city,
      stateName: outlets.stateName,
      pincode: outlets.pincode,
      phone: outlets.phone,
      dayCutoffHour: outlets.dayCutoffHour,
    })
    .from(outlets)
    .where(eq(outlets.id, outletId))
    .limit(1);

  if (!row) throw new Error('Outlet snapshot not found');
  return {
    outlet_id: row.id,
    tenant_id: row.tenantId,
    outlet_code: row.outletCode,
    trade_name: row.tradeName,
    legal_name: row.legalName,
    gstin: row.gstin,
    gst_state_code: row.gstStateCode,
    fssai_number: row.fssaiNumber,
    address_line1: row.addressLine1,
    city: row.city,
    state_name: row.stateName,
    pincode: row.pincode,
    phone: row.phone,
    day_cutoff_hour: Number(row.dayCutoffHour),
  };
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  isStable: number;
  pre: string;
}

function parseSemver(v: string): ParsedSemver | null {
  const clean = v.trim().replace(/^v/, '');
  if (!clean) return null;
  const withoutBuild = clean.split('+')[0]?.trim() ?? '';
  const dashIdx = withoutBuild.indexOf('-');
  const core = dashIdx >= 0 ? withoutBuild.slice(0, dashIdx) : withoutBuild;
  const pre = dashIdx >= 0 ? withoutBuild.slice(dashIdx + 1) : '';
  const parts = core.split('.');
  if (parts.length > 3 || !parts[0] || !/^\d+$/.test(parts[0])) return null;
  const minor = parts[1] ?? '0';
  const patch = parts[2] ?? '0';
  if (!/^\d+$/.test(minor) || !/^\d+$/.test(patch)) return null;
  return {
    major: Number(parts[0]),
    minor: Number(minor),
    patch: Number(patch),
    isStable: dashIdx >= 0 ? 0 : 1,
    pre,
  };
}

function compareSemver(a: ParsedSemver, b: ParsedSemver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.isStable !== b.isStable) return a.isStable - b.isStable;
  return a.pre < b.pre ? -1 : a.pre > b.pre ? 1 : 0;
}

export interface AppUpdateInfo {
  status: 'OK' | 'RECOMMENDED' | 'REQUIRED' | 'UNKNOWN';
  min_version: string;
  latest_version: string;
  download_url?: string;
}

export function evaluateAppUpdate(
  clientVer: string | null | undefined,
  minVer: string,
  latestVer: string,
  downloadUrl?: string | null,
): AppUpdateInfo {
  let status: AppUpdateInfo['status'] = 'OK';
  const trimmed = clientVer?.trim();
  if (trimmed) {
    const c = parseSemver(trimmed);
    const minS = parseSemver(minVer);
    const latS = parseSemver(latestVer);
    if (!c || !minS || !latS) status = 'UNKNOWN';
    else if (compareSemver(c, minS) < 0) status = 'REQUIRED';
    else if (compareSemver(c, latS) < 0) status = 'RECOMMENDED';
    else status = 'OK';
  }
  const out: AppUpdateInfo = {
    status,
    min_version: minVer,
    latest_version: latestVer,
  };
  const url = downloadUrl?.trim();
  if (url) out.download_url = url;
  return out;
}
