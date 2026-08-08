-- Idempotent schema bootstrap for the email-registry Postgres, and the only DDL
-- for it: the deploy, the sandbox CI job and the test bring-up all apply this file.
-- Apply with `pnpm db:migrate`, or psql "$DATABASE_URL" -f scripts/init-schema.sql

CREATE TABLE IF NOT EXISTS jwk_ids (
  id SERIAL PRIMARY KEY,
  network_id VARCHAR(255) NOT NULL,
  jwk_id VARCHAR(66) NOT NULL,
  last_updated TIMESTAMP DEFAULT NOW() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS jwk_network_id_idx
  ON jwk_ids(network_id, jwk_id);
