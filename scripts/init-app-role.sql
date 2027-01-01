-- =====================================================================
-- Provision dedicated non-superuser runtime role for Rasava API.
-- Run ONCE as PostgreSQL superuser after running migrations:
--   psql "$MIGRATION_DATABASE_URL" -v app_password="'STRONG_RANDOM_PASSWORD'" -f scripts/init-app-role.sql
--
-- Then point the API container's DATABASE_URL at rasava_app:
--   postgres://rasava_app:<STRONG_RANDOM_PASSWORD>@postgres:5432/rasava_pos
-- =====================================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rasava_app') THEN
    CREATE ROLE rasava_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
  ELSE
    ALTER ROLE rasava_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
  END IF;
END $$;

-- Caller passes -v app_password="'...'"
\if :{?app_password}
ALTER ROLE rasava_app WITH PASSWORD :app_password;
\endif

SELECT format('GRANT CONNECT ON DATABASE %I TO rasava_app', current_database()) \gexec
GRANT USAGE ON SCHEMA public TO rasava_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO rasava_app;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO rasava_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO rasava_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO rasava_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO rasava_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO rasava_app;

-- Keep migration history read-only to the app role (safe if run before migrate.ts).
DO $$
BEGIN
  IF to_regclass('public._sqlx_migrations') IS NOT NULL THEN
    REVOKE INSERT, UPDATE, DELETE ON TABLE _sqlx_migrations FROM rasava_app;
  END IF;
END $$;
