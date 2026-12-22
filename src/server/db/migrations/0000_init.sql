-- Baseline migration for WP-00.
-- Enables extensions required by the Autumn Room schema (04-data-model.md).
-- No business tables are created in WP-00.
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "btree_gist";
