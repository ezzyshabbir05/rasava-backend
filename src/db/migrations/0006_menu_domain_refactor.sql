-- Phase 1 menu domain refactor:
-- 1. Unified modifier group cardinality (min_choices + max_choices) and group ordering
-- 2. Price/availability override versioning
-- 3. Unify kitchen_note_presets into cooking_instruction_presets (already synced to POS)
-- 4. Clean up orphan links/overrides referencing soft-deleted items/variations/groups

ALTER TABLE addon_groups
  ADD COLUMN IF NOT EXISTS min_choices SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS display_order SMALLINT NOT NULL DEFAULT 1;

UPDATE addon_groups
SET min_choices = 1
WHERE is_required = TRUE AND min_choices = 0;

ALTER TABLE addon_groups
  DROP CONSTRAINT IF EXISTS addon_groups_min_choices_check;
ALTER TABLE addon_groups
  ADD CONSTRAINT addon_groups_min_choices_check CHECK (min_choices >= 0);

ALTER TABLE addon_groups
  DROP CONSTRAINT IF EXISTS addon_groups_min_max_choices_check;
ALTER TABLE addon_groups
  ADD CONSTRAINT addon_groups_min_max_choices_check
  CHECK (max_choices IS NULL OR min_choices <= max_choices);

ALTER TABLE menu_item_price_overrides
  ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1;

ALTER TABLE menu_item_price_overrides
  DROP CONSTRAINT IF EXISTS menu_item_price_overrides_version_check;
ALTER TABLE menu_item_price_overrides
  ADD CONSTRAINT menu_item_price_overrides_version_check CHECK (version >= 1);

-- Migrate any active rows from deprecated kitchen_note_presets into cooking_instruction_presets
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'kitchen_note_presets'
  ) THEN
    INSERT INTO cooking_instruction_presets (tenant_id, outlet_id, label, display_order, is_active, updated_at)
    SELECT k.tenant_id, k.outlet_id, k.label, k.display_order, k.is_active, k.updated_at
    FROM kitchen_note_presets k
    WHERE k.is_active = TRUE
      AND NOT EXISTS (
        SELECT 1 FROM cooking_instruction_presets c
        WHERE c.tenant_id = k.tenant_id
          AND c.outlet_id IS NOT DISTINCT FROM k.outlet_id
          AND c.is_active = TRUE
          AND lower(btrim(c.label)) = lower(btrim(k.label))
      );

    DROP TABLE kitchen_note_presets;
  END IF;
END $$;

-- Clean up orphan links and overrides referencing inactive menu rows
DELETE FROM menu_item_addon_groups l
WHERE EXISTS (
  SELECT 1 FROM menu_items i WHERE i.id = l.menu_item_id AND i.is_active = FALSE
) OR EXISTS (
  SELECT 1 FROM addon_groups g WHERE g.id = l.addon_group_id AND g.is_active = FALSE
) OR (
  l.menu_item_variation_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM menu_item_variations v WHERE v.id = l.menu_item_variation_id AND v.is_active = FALSE
  )
);

DELETE FROM menu_item_price_overrides o
WHERE EXISTS (
  SELECT 1 FROM menu_items i WHERE i.id = o.menu_item_id AND i.is_active = FALSE
) OR (
  o.menu_item_variation_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM menu_item_variations v WHERE v.id = o.menu_item_variation_id AND v.is_active = FALSE
  )
);
