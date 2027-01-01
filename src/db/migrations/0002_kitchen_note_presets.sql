-- Outlet-scoped kitchen instruction / special note autofill suggestions for POS
CREATE TABLE IF NOT EXISTS kitchen_note_presets (
  id UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id UUID NOT NULL,
  label TEXT NOT NULL CHECK (char_length(btrim(label)) >= 1),
  display_order SMALLINT NOT NULL DEFAULT 1,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  version BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT kitchen_note_presets_outlet_id_tenant_id_fkey
    FOREIGN KEY (tenant_id, outlet_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_kitchen_note_presets_outlet
  ON kitchen_note_presets (outlet_id, display_order, label);

CREATE UNIQUE INDEX IF NOT EXISTS idx_kitchen_note_presets_outlet_lower_label
  ON kitchen_note_presets (outlet_id, lower(btrim(label)))
  WHERE is_active = TRUE;

ALTER TABLE kitchen_note_presets ENABLE ROW LEVEL SECURITY;
ALTER TABLE kitchen_note_presets FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS kitchen_note_presets_isolation ON kitchen_note_presets;
CREATE POLICY kitchen_note_presets_isolation ON kitchen_note_presets
  FOR ALL
  TO public
  USING ((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid))
  WITH CHECK ((current_setting('app.is_super_admin'::text, true) = 'true'::text) OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid));
