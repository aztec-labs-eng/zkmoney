-- 001_create_jobs_and_registrations.sql
--
-- Two-table schema for the bridge relayer:
--   relayer_jobs       — persisted job queue entries (sweep and withdraw jobs)
--   user_registrations — deposit EOA -> Aztec recipient mappings

BEGIN;

-- ── Persisted job queue ──────────────────────────────────────────────────────

CREATE TABLE relayer_jobs (
  id         TEXT        PRIMARY KEY,
  type       TEXT        NOT NULL,
  status     TEXT        NOT NULL DEFAULT 'pending',
  phase      TEXT,
  params     JSONB       NOT NULL,
  result     JSONB,
  error      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Fast lookup of jobs by processing status (pending, running, done, failed)
CREATE INDEX idx_relayer_jobs_status
  ON relayer_jobs (status);

-- Fast lookup of jobs by type (sweep, withdraw)
CREATE INDEX idx_relayer_jobs_type
  ON relayer_jobs (type);

-- ── User registrations ───────────────────────────────────────────────────────

CREATE TABLE user_registrations (
  deposit_eoa      TEXT   PRIMARY KEY,
  recipient        TEXT   NOT NULL,
  derivation_index BIGINT NOT NULL
);

COMMIT;
