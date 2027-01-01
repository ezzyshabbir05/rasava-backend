-- Upgrade menu_item_price_overrides into a unified sparse override table
-- supporting both price overrides and per-channel/per-area visibility.
ALTER TABLE menu_item_price_overrides
  ALTER COLUMN price_minor DROP NOT NULL;

ALTER TABLE menu_item_price_overrides
  ADD COLUMN IF NOT EXISTS is_visible BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE menu_item_price_overrides
  DROP CONSTRAINT IF EXISTS menu_item_price_overrides_price_minor_check;

ALTER TABLE menu_item_price_overrides
  ADD CONSTRAINT menu_item_price_overrides_price_minor_check
  CHECK ((price_minor IS NULL) OR (price_minor >= 0));

ALTER TABLE menu_item_price_overrides
  DROP CONSTRAINT IF EXISTS menu_item_price_overrides_non_noop_check;

ALTER TABLE menu_item_price_overrides
  ADD CONSTRAINT menu_item_price_overrides_non_noop_check
  CHECK ((price_minor IS NOT NULL) OR (is_visible = FALSE));
