-- 0014_pos_pin_credentials.sql
-- Separates POS terminal authentication from Web dashboard passwords.
-- Each user gets an optional independent 6-digit numeric POS PIN (Argon2id hash only).
-- Web passwords (auth_accounts.password) MUST NEVER leave PostgreSQL.
-- PINs are intentionally NOT unique per outlet: POS always authenticates via (username, 6-digit PIN),
-- eliminating both PIN collisions and PIN-disclosure oracles.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS pos_pin_hash TEXT,
  ADD COLUMN IF NOT EXISTS pos_pin_updated_at TIMESTAMPTZ;
