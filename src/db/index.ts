import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';

const globalForDb = globalThis as unknown as {
  rasavaPgPool?: Pool;
};

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl && process.env.NODE_ENV === 'production') {
  console.warn('[db] DATABASE_URL is not set.');
}

export const pool =
  globalForDb.rasavaPgPool ??
  new Pool({
    connectionString: databaseUrl,
    max: 16,
    min: 2,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });

if (process.env.NODE_ENV !== 'production') {
  globalForDb.rasavaPgPool = pool;
}

export const db = drizzle(pool, { schema });
export type DbClient = typeof db;
export type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type DbOrTx = DbClient | DbTx;
