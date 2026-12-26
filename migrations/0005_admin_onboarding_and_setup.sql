-- =====================================================================
-- Rasava POS — Admin-only restaurant onboarding, first-login setup wizard,
-- and removal of payment-request approval workflow.
-- =====================================================================

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS setup_completed_at TIMESTAMPTZ;

-- Backfill existing users (including bootstrapped platform admins) so they are
-- never trapped in the first-login restaurant setup wizard.
UPDATE users
SET setup_completed_at = now()
WHERE setup_completed_at IS NULL;

DROP TABLE IF EXISTS license_payment_requests;
