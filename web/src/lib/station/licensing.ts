import type { PoolClient } from 'pg';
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
  client: PoolClient,
  outletId: string,
  now: Date,
): Promise<LicenseSummary> {
  const res = await client.query<{
    outlet_license_id: string;
    status_text: string;
    plan_id: string | null;
    plan_code: string | null;
    plan_name: string | null;
    price_minor: string | null;
    duration_days: number | null;
    starts_at: Date | null;
    valid_until: Date | null;
    grace_until: Date | null;
    license_version: string;
    suspended_reason: string | null;
  }>(
    `SELECT
       ol.id AS outlet_license_id,
       ol.status::text AS status_text,
       ol.plan_id,
       lp.code AS plan_code,
       lp.name AS plan_name,
       lp.price_minor::text AS price_minor,
       lp.duration_days,
       ol.starts_at,
       ol.valid_until,
       ol.grace_until,
       ol.license_version::text AS license_version,
       ol.suspended_reason
     FROM outlet_licenses ol
     LEFT JOIN license_plans lp ON lp.id = ol.plan_id
     WHERE ol.outlet_id = $1`,
    [outletId],
  );
  const row = res.rows[0];
  if (!row) throw new Error('Outlet license row not found');

  const stored = parseLicenseStatus(row.status_text);
  const validUntil = row.valid_until ? new Date(row.valid_until) : null;
  const graceUntil = row.grace_until ? new Date(row.grace_until) : null;
  const effective = deriveEffectiveStatus(stored, validUntil, graceUntil, now);

  return {
    id: row.outlet_license_id,
    status: effective,
    stored_status: stored,
    allows_pos_access: effective === 'ACTIVE' || effective === 'GRACE_PERIOD',
    plan_id: row.plan_id,
    plan_code: row.plan_code,
    plan_name: row.plan_name,
    price_minor: row.price_minor !== null ? Number(row.price_minor) : null,
    duration_days: row.duration_days,
    starts_at: row.starts_at ? new Date(row.starts_at).toISOString() : null,
    valid_until: validUntil ? validUntil.toISOString() : null,
    grace_until: graceUntil ? graceUntil.toISOString() : null,
    days_remaining: remainingDays(validUntil, now),
    license_version: Number(row.license_version),
    suspended_reason: row.suspended_reason,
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
  client: PoolClient,
  outletId: string,
): Promise<OutletSnapshot> {
  const res = await client.query<{
    id: string;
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
  }>(
    `SELECT
       id, tenant_id, outlet_code, trade_name, legal_name,
       gstin::text AS gstin, gst_state_code::text AS gst_state_code, fssai_number::text AS fssai_number,
       address_line1, city, state_name, pincode::text AS pincode, phone, day_cutoff_hour
     FROM outlets
     WHERE id = $1`,
    [outletId],
  );
  const row = res.rows[0];
  if (!row) throw new Error('Outlet snapshot not found');
  return {
    outlet_id: row.id,
    tenant_id: row.tenant_id,
    outlet_code: row.outlet_code,
    trade_name: row.trade_name,
    legal_name: row.legal_name,
    gstin: row.gstin,
    gst_state_code: row.gst_state_code,
    fssai_number: row.fssai_number,
    address_line1: row.address_line1,
    city: row.city,
    state_name: row.state_name,
    pincode: row.pincode,
    phone: row.phone,
    day_cutoff_hour: Number(row.day_cutoff_hour),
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
