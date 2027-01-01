-- Remove per-category default kitchen station and GST rate columns.
ALTER TABLE menu_categories
  DROP CONSTRAINT IF EXISTS menu_categories_default_gst_rate_bps_check;

ALTER TABLE menu_categories
  DROP COLUMN IF EXISTS default_kitchen_station,
  DROP COLUMN IF EXISTS default_gst_rate_bps;
