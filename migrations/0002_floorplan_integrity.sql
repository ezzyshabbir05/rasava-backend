-- Floorplan integrity & performance hardening
-- Normalizes existing rows before enforcing stricter invariants and adds
-- case-insensitive uniqueness + active/ordering indexes for fast POS sync.

-- 1. Normalize service charge invariant on existing rows.
UPDATE floor_sections
SET service_charge_bps = 0
WHERE service_charge_enabled = FALSE
  AND service_charge_bps <> 0;

-- 2. Normalize existing section names (trim outer whitespace) and table codes (trim + uppercase).
UPDATE floor_sections
SET name = btrim(name)
WHERE name <> btrim(name);

UPDATE dining_tables
SET table_code = upper(btrim(table_code))
WHERE table_code <> upper(btrim(table_code));

-- 3. Case-insensitive uniqueness for area names within an outlet.
CREATE UNIQUE INDEX IF NOT EXISTS idx_floor_sections_outlet_lower_name
  ON floor_sections (outlet_id, lower(btrim(name)));

-- 4. Covering indexes for active floorplan reads and POS ordering.
CREATE INDEX IF NOT EXISTS idx_floor_sections_outlet_active_order
  ON floor_sections (outlet_id, is_active, display_order, name);

CREATE INDEX IF NOT EXISTS idx_dining_tables_outlet_active_order
  ON dining_tables (outlet_id, section_id, is_active, display_order, table_code);

-- 5. Enforce service charge consistency and normalized table codes.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_floor_sections_sc_consistency'
  ) THEN
    ALTER TABLE floor_sections
      ADD CONSTRAINT chk_floor_sections_sc_consistency
      CHECK (service_charge_enabled = TRUE OR service_charge_bps = 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_dining_tables_code_normalized'
  ) THEN
    ALTER TABLE dining_tables
      ADD CONSTRAINT chk_dining_tables_code_normalized
      CHECK (table_code = upper(btrim(table_code)) AND char_length(table_code) BETWEEN 1 AND 16);
  END IF;
END $$;
