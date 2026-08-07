-- Rate-limiter counters, shared by every replica so N of them enforce one budget.
--
-- key_hash is HMAC(pepper, key), never the key itself. The keys are client identifiers — IP
-- addresses, and the verified App-Attest / X subjects — and storing them in the clear would make
-- this table an access log visible in every snapshot, backup and replica. Rate limiting only
-- compares keys for equality, so a keyed hash costs nothing. The pepper is required: IPv4 is only
-- 2^32, so an unkeyed digest is reversible by brute force.
--
-- Lapsed rows are swept oldest-first on a bounded per-pass budget: retention is bounded, not
-- exactly one window.
CREATE TABLE IF NOT EXISTS rate_limit_counters (
  namespace  TEXT        NOT NULL,  -- one per limiter; keeps unrelated budgets apart
  key_hash   BYTEA       NOT NULL,  -- HMAC(pepper, client key)
  hits       INT         NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,  -- window end; also the retention bound
  PRIMARY KEY (namespace, key_hash)
);

-- Drives the reclamation sweep.
CREATE INDEX IF NOT EXISTS rate_limit_counters_expires_idx
  ON rate_limit_counters (expires_at);
