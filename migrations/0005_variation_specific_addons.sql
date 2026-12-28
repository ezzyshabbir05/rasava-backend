-- =====================================================================
-- 0005: Re-add simple per-variation add-ons without addon_mode complexity
--       - menu_items.has_variation_addons (BOOLEAN DEFAULT FALSE)
--       - addon_groups.menu_item_variation_id (nullable FK)
--
-- Rule (zero ambiguity):
--   - has_variation_addons = FALSE -> all variants use dish-level groups
--     (addon_groups WHERE menu_item_variation_id IS NULL)
--   - has_variation_addons = TRUE  -> each variant uses its own exact groups
--     (addon_groups WHERE menu_item_variation_id = variant.id; empty = none)
-- =====================================================================

ALTER TABLE menu_items
  ADD COLUMN IF NOT EXISTS has_variation_addons BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE addon_groups
  ADD COLUMN IF NOT EXISTS menu_item_variation_id UUID;

ALTER TABLE addon_groups
  ADD CONSTRAINT fk_addon_groups_variation
  FOREIGN KEY (menu_item_variation_id, tenant_id, outlet_id)
  REFERENCES menu_item_variations(id, tenant_id, outlet_id) ON DELETE CASCADE;

DROP INDEX IF EXISTS idx_addon_groups_item;

CREATE INDEX IF NOT EXISTS idx_addon_groups_item
  ON addon_groups(menu_item_id, display_order)
  WHERE menu_item_variation_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_addon_groups_variation
  ON addon_groups(menu_item_variation_id, display_order)
  WHERE menu_item_variation_id IS NOT NULL;
