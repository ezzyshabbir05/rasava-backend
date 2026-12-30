import { betterAuth } from 'better-auth';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { username } from 'better-auth/plugins';
import { nextCookies } from 'better-auth/next-js';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import { db } from '@/db';
import { authSchema } from '@/db/schema';

/**
 * Shared Argon2id parameters matching Rust `argon2::Argon2::default()` format
 * (`$argon2id$v=19$m=19456,t=2,p=1$...`) so one single hash in `auth_accounts.password`
 * authenticates both Next.js (online) and pos-desktop SQLite (100% offline).
 */
const ARGON2_OPTS = {
  algorithm: 2 as const, // Algorithm.Argon2id (const enum cannot be referenced under isolatedModules)
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
};

export async function hashPasswordArgon2(plain: string): Promise<string> {
  return argon2Hash(plain, ARGON2_OPTS);
}

export async function verifyPasswordArgon2(data: {
  hash: string;
  password: string;
}): Promise<boolean> {
  try {
    return await argon2Verify(data.hash, data.password, ARGON2_OPTS);
  } catch {
    return false;
  }
}

function generateUuidV7(): string {
  // RFC 9562 UUIDv7 using Web Crypto (zero extra deps)
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const ts = BigInt(Date.now());
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL ?? process.env.PUBLIC_WEB_URL ?? 'http://localhost:3000',
  secret: process.env.BETTER_AUTH_SECRET ?? 'dev-only-change-me-to-32-plus-random-chars',
  trustedOrigins: [
    process.env.PUBLIC_WEB_URL ?? 'http://localhost:3000',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ].filter(Boolean),
  database: drizzleAdapter(db, {
    provider: 'pg',
    schema: authSchema,
  }),
  user: {
    modelName: 'users',
    fields: {
      name: 'full_name',
      emailVerified: 'email_verified',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
    additionalFields: {
      tenantId: { type: 'string', required: false, input: false, fieldName: 'tenant_id' },
      phone: { type: 'string', required: false, input: false },
      platformRole: { type: 'string', required: false, input: false, fieldName: 'platform_role' },
      hasRealEmail: { type: 'boolean', required: false, input: false, fieldName: 'has_real_email' },
      mustChangePassword: {
        type: 'boolean',
        required: false,
        input: false,
        fieldName: 'must_change_password',
      },
      isActive: { type: 'boolean', required: false, input: false, fieldName: 'is_active' },
    },
  },
  session: {
    modelName: 'auth_sessions',
    expiresIn: 60 * 60 * 24 * 30, // 30 days
    updateAge: 60 * 60 * 24, // refresh sliding window daily
    fields: {
      userId: 'user_id',
      expiresAt: 'expires_at',
      ipAddress: 'ip_address',
      userAgent: 'user_agent',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  },
  account: {
    modelName: 'auth_accounts',
    fields: {
      userId: 'user_id',
      accountId: 'account_id',
      providerId: 'provider_id',
      accessToken: 'access_token',
      refreshToken: 'refresh_token',
      idToken: 'id_token',
      accessTokenExpiresAt: 'access_token_expires_at',
      refreshTokenExpiresAt: 'refresh_token_expires_at',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  },
  verification: {
    modelName: 'auth_verifications',
    fields: {
      expiresAt: 'expires_at',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  },
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    minPasswordLength: 6,
    password: {
      hash: hashPasswordArgon2,
      verify: verifyPasswordArgon2,
    },
  },
  rateLimit: {
    enabled: true,
    window: 60,
    max: 30,
  },
  advanced: {
    database: {
      generateId: generateUuidV7,
    },
    cookiePrefix: 'rasava',
    useSecureCookies: process.env.NODE_ENV === 'production',
  },
  plugins: [
    username({
      minUsernameLength: 2,
      maxUsernameLength: 50,
    }),
    nextCookies(),
  ],
});

export type Session = typeof auth.$Infer.Session;
