-- 0013_pairing_hardening.sql
-- Adds lightweight, token-free snapshot of paired Secondary (Node) Terminals
-- reported by the Primary (Master) Station on heartbeat so the Cloud dashboard
-- (/devices) displays the complete outlet fleet and warns before replacing an
-- active Primary PC with connected nodes.

ALTER TABLE outlet_master_stations
  ADD COLUMN IF NOT EXISTS lan_clients_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb;
