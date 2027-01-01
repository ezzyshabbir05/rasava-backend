-- 0011_menu_refactor_petpooja_style.sql
-- Clean dev-phase refactor of the menu domain:
-- 1. Removes menu_items.item_kind (+ catalog.item_kinds rule), menu_items.order_types,
--    menu_items.unit_label, and menu_items.is_favorite (+ idx_menu_items_favorites).
-- 2. Introduces reusable `menu_schedules` (named dayparts/time windows) and replaces
--    inline `availability_schedule` jsonb columns with `schedule_id` FKs on
--    menu_categories, menu_items, and menu_item_variations.
-- 3. Introduces reusable `variation_templates` (department + name) linked via
--    menu_item_variations.template_id + department label.
-- 4. Enhances add-on groups/options/links with description, max_qty_per_option,
--    option short_code, and per-link min/max/repeat rule overrides.

-- =====================================================================
-- 1. Remove catalog.item_kinds rule
-- =====================================================================
DELETE FROM platform_rules WHERE rule_key = 'catalog.item_kinds';

-- =====================================================================
-- 2. Create reusable `menu_schedules`
-- =====================================================================
CREATE TABLE IF NOT EXISTS menu_schedules (
  id          UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id   UUID NOT NULL,
  name        TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 64),
  windows     JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  version     BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_menu_schedules_outlet
  ON menu_schedules(outlet_id, is_active, name);
CREATE UNIQUE INDEX IF NOT EXISTS idx_menu_schedules_outlet_lower_name
  ON menu_schedules(outlet_id, lower(btrim(name)))
  WHERE is_active = TRUE;

ALTER TABLE menu_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE menu_schedules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS menu_schedules_isolation ON menu_schedules;
CREATE POLICY menu_schedules_isolation ON menu_schedules
  USING (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DROP TRIGGER IF EXISTS trg_menu_schedules_updated_at ON menu_schedules;
CREATE TRIGGER trg_menu_schedules_updated_at
  BEFORE UPDATE ON menu_schedules
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =====================================================================
-- 3. Create reusable `variation_templates`
-- =====================================================================
CREATE TABLE IF NOT EXISTS variation_templates (
  id            UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id     UUID NOT NULL,
  department    TEXT NOT NULL DEFAULT 'Portion' CHECK (char_length(btrim(department)) BETWEEN 1 AND 48),
  name          TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 64),
  display_order SMALLINT NOT NULL DEFAULT 1,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  version       BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_variation_templates_outlet
  ON variation_templates(outlet_id, is_active, department, display_order);
CREATE UNIQUE INDEX IF NOT EXISTS idx_variation_templates_outlet_dept_name
  ON variation_templates(outlet_id, lower(btrim(department)), lower(btrim(name)))
  WHERE is_active = TRUE;

ALTER TABLE variation_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE variation_templates FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS variation_templates_isolation ON variation_templates;
CREATE POLICY variation_templates_isolation ON variation_templates
  USING (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DROP TRIGGER IF EXISTS trg_variation_templates_updated_at ON variation_templates;
CREATE TRIGGER trg_variation_templates_updated_at
  BEFORE UPDATE ON variation_templates
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =====================================================================
-- 4. Alter `menu_categories`: replace inline jsonb with `schedule_id`
-- =====================================================================
ALTER TABLE menu_categories
  ADD COLUMN IF NOT EXISTS schedule_id UUID;

DO $$
DECLARE
  rec RECORD;
  new_sid UUID;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'menu_categories' AND column_name = 'availability_schedule'
  ) THEN
    FOR rec IN
      SELECT id, tenant_id, outlet_id, name, availability_schedule
      FROM menu_categories
      WHERE availability_schedule IS NOT NULL
        AND jsonb_typeof(availability_schedule->'windows') = 'array'
        AND jsonb_array_length(availability_schedule->'windows') > 0
    LOOP
      SELECT id INTO new_sid FROM menu_schedules
        WHERE outlet_id = rec.outlet_id AND is_active = TRUE
          AND lower(btrim(name)) = lower(btrim(left(rec.name || ' Schedule', 64)))
        LIMIT 1;
      IF new_sid IS NULL THEN
        INSERT INTO menu_schedules (tenant_id, outlet_id, name, windows)
        VALUES (rec.tenant_id, rec.outlet_id, left(btrim(rec.name) || ' Schedule', 64), rec.availability_schedule->'windows')
        RETURNING id INTO new_sid;
      END IF;
      UPDATE menu_categories SET schedule_id = new_sid WHERE id = rec.id;
    END LOOP;
  END IF;
END $$;

ALTER TABLE menu_categories DROP COLUMN IF EXISTS availability_schedule;
ALTER TABLE menu_categories DROP CONSTRAINT IF EXISTS menu_categories_schedule_id_fkey;
ALTER TABLE menu_categories
  ADD CONSTRAINT menu_categories_schedule_id_fkey
  FOREIGN KEY (schedule_id, tenant_id, outlet_id)
  REFERENCES menu_schedules(id, tenant_id, outlet_id)
  ON DELETE SET NULL (schedule_id);
CREATE INDEX IF NOT EXISTS idx_menu_categories_schedule
  ON menu_categories(schedule_id) WHERE schedule_id IS NOT NULL;

-- =====================================================================
-- 5. Alter `menu_items`: drop 4 removed cols + replace inline schedule
-- =====================================================================
ALTER TABLE menu_items
  ADD COLUMN IF NOT EXISTS schedule_id UUID;

DO $$
DECLARE
  rec RECORD;
  new_sid UUID;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'menu_items' AND column_name = 'availability_schedule'
  ) THEN
    FOR rec IN
      SELECT id, tenant_id, outlet_id, name, availability_schedule
      FROM menu_items
      WHERE availability_schedule IS NOT NULL
        AND jsonb_typeof(availability_schedule->'windows') = 'array'
        AND jsonb_array_length(availability_schedule->'windows') > 0
    LOOP
      SELECT id INTO new_sid FROM menu_schedules
        WHERE outlet_id = rec.outlet_id AND is_active = TRUE
          AND lower(btrim(name)) = lower(btrim(left(rec.name || ' Schedule', 64)))
        LIMIT 1;
      IF new_sid IS NULL THEN
        INSERT INTO menu_schedules (tenant_id, outlet_id, name, windows)
        VALUES (rec.tenant_id, rec.outlet_id, left(btrim(rec.name) || ' Schedule', 64), rec.availability_schedule->'windows')
        RETURNING id INTO new_sid;
      END IF;
      UPDATE menu_items SET schedule_id = new_sid WHERE id = rec.id;
    END LOOP;
  END IF;
END $$;

DROP INDEX IF EXISTS idx_menu_items_favorites;
ALTER TABLE menu_items DROP CONSTRAINT IF EXISTS menu_items_item_kind_check;
ALTER TABLE menu_items DROP CONSTRAINT IF EXISTS menu_items_order_types_check;
ALTER TABLE menu_items DROP CONSTRAINT IF EXISTS menu_items_unit_label_check;

ALTER TABLE menu_items
  DROP COLUMN IF EXISTS item_kind,
  DROP COLUMN IF EXISTS order_types,
  DROP COLUMN IF EXISTS unit_label,
  DROP COLUMN IF EXISTS is_favorite,
  DROP COLUMN IF EXISTS availability_schedule;

ALTER TABLE menu_items DROP CONSTRAINT IF EXISTS menu_items_schedule_id_fkey;
ALTER TABLE menu_items
  ADD CONSTRAINT menu_items_schedule_id_fkey
  FOREIGN KEY (schedule_id, tenant_id, outlet_id)
  REFERENCES menu_schedules(id, tenant_id, outlet_id)
  ON DELETE SET NULL (schedule_id);
CREATE INDEX IF NOT EXISTS idx_menu_items_schedule
  ON menu_items(schedule_id) WHERE schedule_id IS NOT NULL;

-- =====================================================================
-- 6. Alter `menu_item_variations`: template_id, department, schedule_id
-- =====================================================================
ALTER TABLE menu_item_variations
  ADD COLUMN IF NOT EXISTS template_id UUID,
  ADD COLUMN IF NOT EXISTS department TEXT,
  ADD COLUMN IF NOT EXISTS schedule_id UUID;

ALTER TABLE menu_item_variations DROP CONSTRAINT IF EXISTS menu_item_variations_template_id_fkey;
ALTER TABLE menu_item_variations
  ADD CONSTRAINT menu_item_variations_template_id_fkey
  FOREIGN KEY (template_id, tenant_id, outlet_id)
  REFERENCES variation_templates(id, tenant_id, outlet_id)
  ON DELETE SET NULL (template_id);

ALTER TABLE menu_item_variations DROP CONSTRAINT IF EXISTS menu_item_variations_schedule_id_fkey;
ALTER TABLE menu_item_variations
  ADD CONSTRAINT menu_item_variations_schedule_id_fkey
  FOREIGN KEY (schedule_id, tenant_id, outlet_id)
  REFERENCES menu_schedules(id, tenant_id, outlet_id)
  ON DELETE SET NULL (schedule_id);

CREATE INDEX IF NOT EXISTS idx_menu_item_variations_schedule
  ON menu_item_variations(schedule_id) WHERE schedule_id IS NOT NULL;

-- =====================================================================
-- 7. Enhance `addon_groups`, `addon_options`, `menu_item_addon_groups`
-- =====================================================================
ALTER TABLE addon_groups
  ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS max_qty_per_option SMALLINT;

ALTER TABLE addon_groups DROP CONSTRAINT IF EXISTS addon_groups_max_qty_per_option_check;
ALTER TABLE addon_groups
  ADD CONSTRAINT addon_groups_max_qty_per_option_check
  CHECK (max_qty_per_option IS NULL OR (max_qty_per_option >= 1 AND max_qty_per_option <= 50));

ALTER TABLE addon_options
  ADD COLUMN IF NOT EXISTS short_code TEXT;

ALTER TABLE menu_item_addon_groups
  ADD COLUMN IF NOT EXISTS min_choices_override SMALLINT,
  ADD COLUMN IF NOT EXISTS max_choices_override SMALLINT,
  ADD COLUMN IF NOT EXISTS allow_repeat_override BOOLEAN;

ALTER TABLE menu_item_addon_groups DROP CONSTRAINT IF EXISTS menu_item_addon_groups_min_override_check;
ALTER TABLE menu_item_addon_groups
  ADD CONSTRAINT menu_item_addon_groups_min_override_check
  CHECK (min_choices_override IS NULL OR min_choices_override >= 0);

ALTER TABLE menu_item_addon_groups DROP CONSTRAINT IF EXISTS menu_item_addon_groups_max_override_check;
ALTER TABLE menu_item_addon_groups
  ADD CONSTRAINT menu_item_addon_groups_max_override_check
  CHECK (max_choices_override IS NULL OR max_choices_override >= 1);

ALTER TABLE menu_item_addon_groups DROP CONSTRAINT IF EXISTS menu_item_addon_groups_min_max_override_check;
ALTER TABLE menu_item_addon_groups
  ADD CONSTRAINT menu_item_addon_groups_min_max_override_check
  CHECK (min_choices_override IS NULL OR max_choices_override IS NULL OR min_choices_override <= max_choices_override);
