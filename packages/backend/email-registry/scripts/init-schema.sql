-- Idempotent schema bootstrap for the email-registry Postgres.
-- Mirrors the DDL in test/setup/db.ts:ensureTablesExist so CI and tests stay
-- in sync. Apply with: psql "$DATABASE_URL" -f scripts/init-schema.sql

CREATE TABLE IF NOT EXISTS escrow_records (
  id SERIAL PRIMARY KEY,
  network_id VARCHAR(255) NOT NULL,
  contract_address VARCHAR(66) NOT NULL,
  tx_hash VARCHAR(66) NOT NULL,
  created_at TIMESTAMP DEFAULT NOW() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS escrow_network_contract_idx
  ON escrow_records(network_id, contract_address);

CREATE TABLE IF NOT EXISTS jwk_ids (
  id SERIAL PRIMARY KEY,
  network_id VARCHAR(255) NOT NULL,
  jwk_id VARCHAR(66) NOT NULL,
  last_updated TIMESTAMP DEFAULT NOW() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS jwk_network_id_idx
  ON jwk_ids(network_id, jwk_id);

CREATE TABLE IF NOT EXISTS sub_hash_mappings (
  id SERIAL PRIMARY KEY,
  network_id VARCHAR(255) NOT NULL,
  email_hash VARCHAR(66) NOT NULL,
  sub_hash VARCHAR(66) NOT NULL,
  created_at TIMESTAMP DEFAULT NOW() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS subhash_network_email_idx
  ON sub_hash_mappings(network_id, email_hash);
