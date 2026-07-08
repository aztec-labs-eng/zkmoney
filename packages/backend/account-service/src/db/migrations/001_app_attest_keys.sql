-- App-Attest device keys + monotonic assertion counter.
--
-- Scoped to account-service (Q4: scope-per-service shape). ens-gateway's
-- app_attest_keys cannot be reused verbatim — its tagging_public_key is NOT
-- NULL and account-service has no tagging-key analog (verified 2026-06-29).
-- Sharing that store would need a nullable tagging column / wrapper.
--
-- The counter is advanced with an atomic compare-and-swap in the gating
-- middleware (see PgAppAttestStore.advanceCounter) — NOT the read-then-write
-- ens-gateway uses — to close the TOCTOU replay race in front of signing.
CREATE TABLE IF NOT EXISTS app_attest_keys (
  key_id      TEXT PRIMARY KEY,
  public_key  TEXT NOT NULL,
  counter     BIGINT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
