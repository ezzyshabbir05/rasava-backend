import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';
import * as relations from './schema/relations';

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

const fullSchema = { ...schema, ...relations };

export const db = drizzle(pool, { schema: fullSchema });
export type DbClient = typeof db;
export type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type DbOrTx = DbClient | DbTx;
