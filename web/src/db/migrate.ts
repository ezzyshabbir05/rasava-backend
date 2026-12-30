import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(__dirname, 'migrations');

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to run migrations.');
  }

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    // Compatible with existing SQLx `_sqlx_migrations` table on deployed VPS databases.
    await client.query(`
      CREATE TABLE IF NOT EXISTS _sqlx_migrations (
        version        BIGINT PRIMARY KEY,
        description    TEXT NOT NULL,
        installed_on   TIMESTAMPTZ NOT NULL DEFAULT now(),
        success        BOOLEAN NOT NULL,
        checksum       BYTEA NOT NULL,
        execution_time BIGINT NOT NULL
      )
    `);

    const appliedRes = await client.query<{ version: string }>(
      'SELECT version::text AS version FROM _sqlx_migrations WHERE success = TRUE',
    );
    const applied = new Set(appliedRes.rows.map((r) => Number(r.version)));

    const files = readdirSync(migrationsDir)
      .filter((f) => /^\d+_.*\.sql$/.test(f))
      .sort();

    let count = 0;
    for (const file of files) {
      const m = file.match(/^(\d+)_(.*)\.sql$/);
      if (!m) continue;
      const version = Number(m[1]);
      const description = m[2]!.replace(/_/g, ' ');
      if (applied.has(version)) continue;

      const sql = readFileSync(join(migrationsDir, file), 'utf8');
      const checksum = createHash('sha384').update(sql).digest();
      const startNs = process.hrtime.bigint();

      console.info(`Applying migration ${file}...`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        const elapsedNs = process.hrtime.bigint() - startNs;
        await client.query(
          `INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time)
           VALUES ($1, $2, TRUE, $3, $4)`,
          [version, description, checksum, elapsedNs.toString()],
        );
        await client.query('COMMIT');
        count++;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      }
    }

    const latestRes = await client.query<{ ver: string | null }>(
      'SELECT MAX(version)::text AS ver FROM _sqlx_migrations WHERE success = TRUE',
    );
    console.info(
      `Migrations complete (${count} applied). Latest schema version: ${latestRes.rows[0]?.ver ?? 'none'}`,
    );
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
