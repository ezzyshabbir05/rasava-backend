-- =====================================================================
-- 0004: Simplify Variants & Add-ons
--       - Remove per-variation add-ons (addon_groups.menu_item_variation_id)
--       - Remove menu_item_variations.addon_mode
--       Every add-on group belongs directly to its dish.
-- =====================================================================

-- Promote any existing variation-specific add-on groups to dish-level (zero data loss).
UPDATE addon_groups
SET menu_item_variation_id = NULL
WHERE menu_item_variation_id IS NOT NULL;

DROP INDEX IF EXISTS idx_addon_groups_variation;
DROP INDEX IF EXISTS idx_addon_groups_item;

ALTER TABLE addon_groups DROP CONSTRAINT IF EXISTS fk_addon_groups_variation;
ALTER TABLE addon_groups DROP COLUMN IF EXISTS menu_item_variation_id;

CREATE INDEX IF NOT EXISTS idx_addon_groups_item
  ON addon_groups(menu_item_id, display_order);

-- Remove addon_mode from menu_item_variations.
ALTER TABLE menu_item_variations DROP COLUMN IF EXISTS addon_mode;
