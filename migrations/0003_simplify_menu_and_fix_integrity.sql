-- =====================================================================
-- 0003: Simplify Menu (Flat 1-Level Categories, No Variation Templates,
--       Inline Dish/Variation-Owned Add-on Groups) & Fix Integrity
-- =====================================================================

-- 1. Flatten menu_categories to strictly 1 level (remove parent_id)
WITH ordered AS (
  SELECT
    c.id,
    ROW_NUMBER() OVER (
      PARTITION BY c.outlet_id
      ORDER BY
        COALESCE(p.display_order, c.display_order) ASC,
        CASE WHEN c.parent_id IS NULL THEN 0 ELSE 1 END ASC,
        c.display_order ASC,
        lower(c.name) ASC,
        c.id ASC
    )::SMALLINT AS new_order
  FROM menu_categories c
  LEFT JOIN menu_categories p ON p.id = c.parent_id
)
UPDATE menu_categories c
SET display_order = o.new_order
FROM ordered o
WHERE c.id = o.id;

ALTER TABLE menu_categories DROP COLUMN IF EXISTS parent_id;

-- 2. Remove reusable variation templates completely
ALTER TABLE menu_item_variations DROP COLUMN IF EXISTS variation_template_id;
DROP TABLE IF EXISTS variation_template_options;
DROP TABLE IF EXISTS variation_templates;

-- 3. Variation integrity fixes:
--    - explicit addon_mode ('INHERIT' | 'OVERRIDE' | 'NONE')
--    - nullable packing_charge_minor (NULL = inherit dish default, 0 = explicit free)
--    - unique active short_code per outlet
ALTER TABLE menu_item_variations
  ADD COLUMN IF NOT EXISTS addon_mode TEXT NOT NULL DEFAULT 'INHERIT'
  CHECK (addon_mode IN ('INHERIT', 'OVERRIDE', 'NONE'));

UPDATE menu_item_variations v
SET addon_mode = 'OVERRIDE'
WHERE EXISTS (
  SELECT 1
  FROM menu_item_variation_addon_groups l
  WHERE l.menu_item_variation_id = v.id
);

ALTER TABLE menu_item_variations
  ALTER COLUMN packing_charge_minor DROP NOT NULL;

ALTER TABLE menu_item_variations
  ALTER COLUMN packing_charge_minor DROP DEFAULT;

UPDATE menu_item_variations
SET short_code = NULLIF(btrim(short_code), '')
WHERE short_code IS NOT NULL;

UPDATE menu_items
SET short_code = NULLIF(btrim(short_code), '')
WHERE short_code IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_menu_item_variations_outlet_short_code
  ON menu_item_variations(outlet_id, lower(short_code))
  WHERE short_code IS NOT NULL AND is_active = TRUE;

-- 4. Convert addon_groups from shared outlet library to inline dish/variation ownership
ALTER TABLE addon_groups
  ADD COLUMN IF NOT EXISTS menu_item_id UUID,
  ADD COLUMN IF NOT EXISTS menu_item_variation_id UUID;

DO $$
DECLARE
  v_group RECORD;
  v_link RECORD;
  v_is_first BOOLEAN;
  v_new_group_id UUID;
  v_item RECORD;
  v_new_item_id UUID;
  v_recipe RECORD;
  v_new_recipe_id UUID;
BEGIN
  FOR v_group IN
    SELECT id, tenant_id, outlet_id, name, min_select, max_select,
           allow_multiple_per_option, max_quantity_per_option,
           is_active, version
    FROM addon_groups
    WHERE menu_item_id IS NULL
  LOOP
    v_is_first := TRUE;

    FOR v_link IN
      SELECT menu_item_id, NULL::UUID AS menu_item_variation_id, display_order
      FROM menu_item_addon_groups
      WHERE addon_group_id = v_group.id
      UNION ALL
      SELECT v.menu_item_id, l.menu_item_variation_id, l.display_order
      FROM menu_item_variation_addon_groups l
      JOIN menu_item_variations v ON v.id = l.menu_item_variation_id
      WHERE l.addon_group_id = v_group.id
      ORDER BY display_order ASC
    LOOP
      IF v_is_first THEN
        -- Preserve original addon_group.id and addon_items.id (and any attached recipes)
        UPDATE addon_groups
        SET menu_item_id = v_link.menu_item_id,
            menu_item_variation_id = v_link.menu_item_variation_id,
            display_order = v_link.display_order
        WHERE id = v_group.id;
        v_is_first := FALSE;
      ELSE
        -- Clone inline group + options + recipes for each additional dish/variation
        v_new_group_id := uuidv7();
        INSERT INTO addon_groups
          (id, tenant_id, outlet_id, menu_item_id, menu_item_variation_id,
           name, min_select, max_select, allow_multiple_per_option,
           max_quantity_per_option, display_order, is_active, version)
        VALUES
          (v_new_group_id, v_group.tenant_id, v_group.outlet_id,
           v_link.menu_item_id, v_link.menu_item_variation_id,
           v_group.name, v_group.min_select, v_group.max_select,
           v_group.allow_multiple_per_option, v_group.max_quantity_per_option,
           v_link.display_order, v_group.is_active, 1);

        FOR v_item IN
          SELECT id, name, dietary_type, price_minor, is_default,
                 is_available, auto_turn_on_at, is_active, display_order
          FROM addon_items
          WHERE addon_group_id = v_group.id
          ORDER BY display_order ASC
        LOOP
          v_new_item_id := uuidv7();
          INSERT INTO addon_items
            (id, tenant_id, outlet_id, addon_group_id, name, dietary_type,
             price_minor, is_default, is_available, auto_turn_on_at,
             is_active, display_order, version)
          VALUES
            (v_new_item_id, v_group.tenant_id, v_group.outlet_id, v_new_group_id,
             v_item.name, v_item.dietary_type, v_item.price_minor, v_item.is_default,
             v_item.is_available, v_item.auto_turn_on_at, v_item.is_active,
             v_item.display_order, 1);

          FOR v_recipe IN
            SELECT id, yield_quantity_thousandths, notes, is_active
            FROM recipes
            WHERE addon_item_id = v_item.id AND is_active = TRUE
          LOOP
            v_new_recipe_id := uuidv7();
            INSERT INTO recipes
              (id, tenant_id, outlet_id, addon_item_id, yield_quantity_thousandths, notes, is_active, version)
            VALUES
              (v_new_recipe_id, v_group.tenant_id, v_group.outlet_id, v_new_item_id,
               v_recipe.yield_quantity_thousandths, v_recipe.notes, v_recipe.is_active, 1);

            INSERT INTO recipe_ingredients
              (recipe_id, raw_material_id, tenant_id, outlet_id, quantity_thousandths, wastage_pct_bps)
            SELECT v_new_recipe_id, raw_material_id, tenant_id, outlet_id, quantity_thousandths, wastage_pct_bps
            FROM recipe_ingredients
            WHERE recipe_id = v_recipe.id;
          END LOOP;
        END LOOP;
      END IF;
    END LOOP;
  END LOOP;
END $$;

-- Drop unused shared library groups (not linked to any dish or variation)
DELETE FROM addon_groups WHERE menu_item_id IS NULL;

-- Drop any orphaned recipes whose addon_item was deleted with an unused library group
DELETE FROM recipes r
WHERE r.addon_item_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM addon_items ai WHERE ai.id = r.addon_item_id);

ALTER TABLE addon_groups
  ALTER COLUMN menu_item_id SET NOT NULL;

ALTER TABLE addon_groups
  ADD CONSTRAINT fk_addon_groups_menu_item
  FOREIGN KEY (menu_item_id, tenant_id, outlet_id)
  REFERENCES menu_items(id, tenant_id, outlet_id) ON DELETE CASCADE;

ALTER TABLE addon_groups
  ADD CONSTRAINT fk_addon_groups_variation
  FOREIGN KEY (menu_item_variation_id, tenant_id, outlet_id)
  REFERENCES menu_item_variations(id, tenant_id, outlet_id) ON DELETE CASCADE;

DROP TABLE IF EXISTS menu_item_variation_addon_groups;
DROP TABLE IF EXISTS menu_item_addon_groups;

CREATE INDEX IF NOT EXISTS idx_addon_groups_item
  ON addon_groups(menu_item_id, display_order)
  WHERE menu_item_variation_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_addon_groups_variation
  ON addon_groups(menu_item_variation_id, display_order)
  WHERE menu_item_variation_id IS NOT NULL;
