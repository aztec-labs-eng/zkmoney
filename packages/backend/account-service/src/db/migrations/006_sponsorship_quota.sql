-- Per-subject sponsorship quota: at most N sponsored ops per verified credential
-- subject per rolling window, enforced at POST /paymaster/sponsor.
--
-- This is a COUNTER, not a grant store — the grant itself lives with Pimlico. It
-- exists because Pimlico's own per-user cap keys on the smart-account ADDRESS,
-- which an attacker mints fresh on every deploy; the gate's verified subject
-- (App-Attest keyId / X user id) is the identity that cannot be rotated for free.
-- That is the gap 005 left when it dropped sponsorship_claims on the reasoning
-- that "the sponsor bounds spend".
--
-- Durable rather than in-process because the replay decision needs per-slot state,
-- the count must survive restarts and deploys (an in-memory counter is a free
-- refill), and the service may one day run more than one replica.
--
-- A slot is (subject, account, nonce): pre-inclusion retries rebuild against the
-- same nonce and replay for free, while any op that advances the nonce — a later
-- sponsored updateUserL2Address — is new spend and takes its own slot.
--
-- subject is namespaced by credential kind ("app-attest:<keyId>" / "x-session:<id>")
-- so the two subject spaces cannot collide.
--
-- lease_id is the release right: only the current lease holder may delete a slot, so a
-- straggling release cannot free one another request now owns. The router narrows that
-- further and releases only slots it OPENED — a re-owned slot's predecessor may have been
-- sponsored without the ledger recording it.
-- sponsored_at marks spend that actually happened — releaseSlot never deletes such a
-- row, though the retention sweep drops it once its window has lapsed. The same sweep
-- stamps rows left unsettled past the settle window, so no slot stays re-ownable forever.
CREATE TABLE IF NOT EXISTS sponsorship_quota (
  subject      TEXT        NOT NULL,  -- "<credential kind>:<verified subject>"
  account      BYTEA       NOT NULL,  -- the L1 OxideAccount being sponsored
  nonce        NUMERIC     NOT NULL,  -- the op's EntryPoint nonce
  lease_id     UUID        NOT NULL,  -- current owner's release right
  granted_at   TIMESTAMPTZ NOT NULL,  -- window basis; refreshed on redrive
  sponsored_at TIMESTAMPTZ,           -- NULL until a downstream sponsor succeeded
  PRIMARY KEY (subject, account, nonce)
);

-- The in-window count per subject, the hot read on every sponsor.
CREATE INDEX IF NOT EXISTS sponsorship_quota_subject_granted_idx
  ON sponsorship_quota (subject, granted_at);
