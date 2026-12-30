import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';

const globalForDb = globalThis as unknown as {
  rasavaPgPool?: Pool;
};

export const pool =
  globalForDb.rasavaPgPool ??
  new Pool({
    connectionString: process.env.DATABASE_URL,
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
