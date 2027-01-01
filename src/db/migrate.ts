import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = dirname(fileURLToPath(import.meta.url));
const backendRoot = join(__dirname, '..', '..');
const migrationsDir = join(__dirname, 'migrations');

function loadEnvFile(filePath: string) {
  if (!existsSync(filePath)) return;
  const content = readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const cleaned = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIdx = cleaned.indexOf('=');
    if (eqIdx === -1) continue;
    const key = cleaned.slice(0, eqIdx).trim();
    if (!key || process.env[key] !== undefined) continue;
    let value = cleaned.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

async function main() {
  loadEnvFile(join(backendRoot, '.env.local'));
  loadEnvFile(join(backendRoot, '.env'));

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to run migrations (set in environment, .env.local, or .env).');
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

    const appliedRes = await client.query<{ version: string; checksum: Buffer }>(
      'SELECT version::text AS version, checksum FROM _sqlx_migrations WHERE success = TRUE',
    );
    const applied = new Map(appliedRes.rows.map((r) => [Number(r.version), r.checksum]));

    const files = readdirSync(migrationsDir)
      .filter((f) => /^\d+_.*\.sql$/.test(f))
      .sort((a, b) => {
        const va = Number(a.match(/^(\d+)_/)?.[1] ?? 0);
        const vb = Number(b.match(/^(\d+)_/)?.[1] ?? 0);
        return va - vb || a.localeCompare(b);
      });

    let count = 0;
    for (const file of files) {
      const m = file.match(/^(\d+)_(.*)\.sql$/);
      if (!m) continue;
      const version = Number(m[1]);
      const description = m[2]!.replace(/_/g, ' ');
      const sql = readFileSync(join(migrationsDir, file), 'utf8');
      const checksum = createHash('sha384').update(sql).digest();
      const prevChecksum = applied.get(version);
      if (prevChecksum) {
        if (!prevChecksum.equals(checksum)) {
          console.warn(
            `[migrate] WARNING: checksum mismatch for already-applied migration ${file} (v${version}). Applied SQL files should be immutable.`,
          );
        }
        continue;
      }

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
