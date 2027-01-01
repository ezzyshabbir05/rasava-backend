-- Fix reversed composite foreign key column order on kitchen_note_presets.
-- Migration 0002 created FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets(id, tenant_id),
-- which fails every insert because tenant_id and outlet_id are swapped.
ALTER TABLE kitchen_note_presets
  DROP CONSTRAINT IF EXISTS kitchen_note_presets_outlet_id_tenant_id_fkey;

ALTER TABLE kitchen_note_presets
  ADD CONSTRAINT kitchen_note_presets_outlet_id_tenant_id_fkey
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE;
