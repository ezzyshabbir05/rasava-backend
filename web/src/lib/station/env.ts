import type { KeyObject } from 'node:crypto';
import { rawPublicKeyB64FromPrivate, signingKeyFromB64 } from './crypto.ts';

export const DEFAULT_PUBLIC_APP_URL = 'https://app.rasava.in';

export interface StationConfig {
  publicAppUrl: string;
  publicWebUrl: string;
  licenseSigningKid: string;
  licenseSigningKey: KeyObject;
  licensePublicKeyB64: string;
  licensePrevSigningKid: string | null;
  licensePrevPublicKeyB64: string | null;
  minPosAppVersion: string;
  latestPosAppVersion: string;
  posDownloadUrl: string;
}

const globalForStationCfg = globalThis as unknown as {
  rasavaStationConfig?: StationConfig;
};

export function getStationConfig(): StationConfig {
  if (globalForStationCfg.rasavaStationConfig) {
    return globalForStationCfg.rasavaStationConfig;
  }

  const publicAppUrl = (process.env.PUBLIC_WEB_URL ?? process.env.PUBLIC_API_URL ?? DEFAULT_PUBLIC_APP_URL)
    .trim()
    .replace(/\/+$/, '');
  const licenseSigningKid = (process.env.LICENSE_SIGNING_KID ?? 'rasava-ed25519-v1').trim();
  const privB64 = (process.env.LICENSE_SIGNING_KEY_B64 ?? '').trim();
  if (!privB64) {
    throw new Error('LICENSE_SIGNING_KEY_B64 is required (run `node --experimental-strip-types scripts/keygen.ts`).');
  }

  const licenseSigningKey = signingKeyFromB64(privB64);
  const licensePublicKeyB64 = rawPublicKeyB64FromPrivate(licenseSigningKey);

  const prevKid = process.env.LICENSE_PREV_SIGNING_KID?.trim() || null;
  const prevPub = process.env.LICENSE_PREV_SIGNING_PUBKEY_B64?.trim() || null;

  const cfg: StationConfig = {
    publicAppUrl,
    publicWebUrl: publicAppUrl,
    licenseSigningKid,
    licenseSigningKey,
    licensePublicKeyB64,
    licensePrevSigningKid: prevKid,
    licensePrevPublicKeyB64: prevPub,
    minPosAppVersion: (process.env.MIN_POS_APP_VERSION ?? '0.1.0').trim(),
    latestPosAppVersion: (process.env.LATEST_POS_APP_VERSION ?? '0.1.0').trim(),
    posDownloadUrl: (process.env.POS_DOWNLOAD_URL ?? 'https://downloads.rasava.in/pos/').trim(),
  };

  globalForStationCfg.rasavaStationConfig = cfg;
  return cfg;
}

export function buildPublicKeysList(cfg: StationConfig): Array<{
  kid: string;
  pubkey_b64: string;
  active: boolean;
}> {
  const keys = [
    {
      kid: cfg.licenseSigningKid,
      pubkey_b64: cfg.licensePublicKeyB64,
      active: true,
    },
  ];
  if (cfg.licensePrevSigningKid && cfg.licensePrevPublicKeyB64) {
    keys.push({
      kid: cfg.licensePrevSigningKid,
      pubkey_b64: cfg.licensePrevPublicKeyB64,
      active: false,
    });
  }
  return keys;
}
