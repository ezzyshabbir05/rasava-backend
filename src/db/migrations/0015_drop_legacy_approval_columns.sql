-- 0015_drop_legacy_approval_columns.sql
-- Pure RBAC architecture: no manager approval/override PIN or discount override flag.

ALTER TABLE discounts
  DROP COLUMN IF EXISTS requires_manager_approval;
