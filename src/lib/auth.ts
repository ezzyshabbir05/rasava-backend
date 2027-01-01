import { betterAuth } from 'better-auth';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { username } from 'better-auth/plugins';
import { nextCookies } from 'better-auth/next-js';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import { db } from '@/db';
import { authSchema } from '@/db/schema';
import { generateUuidV7 } from '@/lib/station/crypto';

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

const rawAuthSecret = process.env.BETTER_AUTH_SECRET;
if (process.env.NODE_ENV === 'production' && (!rawAuthSecret || rawAuthSecret.length < 32)) {
  throw new Error('BETTER_AUTH_SECRET (>= 32 characters) is required in production.');
}

const defaultPublicOrigin = process.env.PUBLIC_WEB_URL ?? 'http://localhost:3000';
const trustedOrigins =
  process.env.NODE_ENV === 'production'
    ? [defaultPublicOrigin].filter(Boolean)
    : [defaultPublicOrigin, 'http://localhost:3000', 'http://127.0.0.1:3000'].filter(Boolean);

export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL ?? defaultPublicOrigin,
  secret: rawAuthSecret ?? 'dev-only-change-me-to-32-plus-random-chars',
  trustedOrigins,
  database: drizzleAdapter(db, {
    provider: 'pg',
    schema: authSchema,
  }),
  user: {
    modelName: 'users',
    additionalFields: {
      tenantId: { type: 'string', required: false, input: false },
      phone: { type: 'string', required: false, input: false },
      platformRole: { type: 'string', required: false, input: false },
      hasRealEmail: { type: 'boolean', required: false, input: false },
      mustChangePassword: { type: 'boolean', required: false, input: false },
      isActive: { type: 'boolean', required: false, input: false },
    },
  },
  session: {
    modelName: 'auth_sessions',
    expiresIn: 60 * 60 * 24 * 30, // 30 days
    updateAge: 60 * 60 * 24, // refresh sliding window daily
  },
  account: {
    modelName: 'auth_accounts',
  },
  verification: {
    modelName: 'auth_verifications',
  },
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    minPasswordLength: 8,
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
