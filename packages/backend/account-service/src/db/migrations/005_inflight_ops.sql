-- Durable in-flight L1-op journal (Phase B). Every bundler-EOA transaction the
-- registration driver submits is journaled BEFORE broadcast, so a crash between
-- sign and send never loses a KMS-nondeterministic tx, and the lease-holding
-- driver resumes any open row on boot — including work another (non-lease-holding)
-- task accepted over HTTP and only journaled. The table doubles as the
-- cross-process work source (pollOpen).
--
-- Bearer material — packed_op and each send record's raw_tx — is nulled the moment
-- a row reaches a terminal state: a reader with the signed op could resubmit it
-- with an arbitrary gas-refund beneficiary, and a raw tx is rebroadcastable. The
-- tx HASHES, name_hash, and user_op_hash are NON-secret and RETAINED, so a terminal
-- row stays findable by (account, name_hash) for status and by user_op_hash for
-- idempotency, and receipts still match by hash. Assumes a least-privilege,
-- at-rest-encrypted service DB. Row volume is bounded by the onboarding IP rate
-- limiter times the drive window.
--
-- Structural per-kind invariants are CHECK-enforced (deploy needs account+bootstrap;
-- bundle needs account+user_op_hash+op_nonce; nonce_cancel needs l1_nonce). Bearer
-- payloads are NOT checked, since they are nulled at terminal. The signup-vs-update
-- bundle distinction (signup carries name_hash) is enforced by the store's typed
-- inserts, not the DB — a null name_hash is a valid UPDATE bundle.
CREATE TABLE IF NOT EXISTS inflight_ops (
  id            BIGSERIAL   PRIMARY KEY,
  kind          TEXT        NOT NULL,  -- 'deploy' | 'bundle' | 'nonce_cancel'
  account       BYTEA,                 -- the L1 OxideAccount; NULL only for an orphan-nonce cancel
  bootstrap     BYTEA,                 -- deploy: the factory.deploy(bootstrap) input, so any task can encode the tx
  user_op_hash  BYTEA,                 -- bundle: EntryPoint userOpHash; the idempotency anchor (unique when present)
  op_nonce      NUMERIC,               -- bundle: the EntryPoint account nonce the op spends (NOT the L1 send nonce)
  name_hash     BYTEA,                 -- signup bundle: the Registry name; retained after redaction (status key)
  packed_op     JSONB,                 -- bundle: the signed op; bearer-grade, nulled on terminal
  l1_nonce      NUMERIC,               -- the bundler-EOA nonce this row's sends spend
  drive_until   NUMERIC     NOT NULL,  -- unix seconds; past this the driver cancels the nonce
  status        TEXT        NOT NULL,  -- accepted | waiting_deploy | submitted | cancelling | mined | expired | failed
  send_records  JSONB       NOT NULL DEFAULT '[]'::jsonb,  -- [{txHash, rawTx, maxFeePerGas, maxPriorityFeePerGas, reason, sentAt}]; raw_tx nulled on terminal
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT inflight_kind_chk   CHECK (kind IN ('deploy', 'bundle', 'nonce_cancel')),
  CONSTRAINT inflight_status_chk CHECK (status IN ('accepted', 'waiting_deploy', 'submitted', 'cancelling', 'mined', 'expired', 'failed')),
  CONSTRAINT inflight_deploy_chk CHECK (kind <> 'deploy'       OR (account IS NOT NULL AND bootstrap IS NOT NULL)),
  CONSTRAINT inflight_bundle_chk CHECK (kind <> 'bundle'       OR (account IS NOT NULL AND user_op_hash IS NOT NULL AND op_nonce IS NOT NULL)),
  CONSTRAINT inflight_cancel_chk CHECK (kind <> 'nonce_cancel' OR l1_nonce IS NOT NULL)
);

-- Idempotency anchor: one row per EntryPoint userOpHash. A re-POST of the same signed
-- op maps to its existing row rather than opening a second submission chain.
CREATE UNIQUE INDEX IF NOT EXISTS inflight_user_op_hash_uq
  ON inflight_ops (user_op_hash) WHERE user_op_hash IS NOT NULL;

-- The open (non-terminal) set the driver polls and reconciles on boot.
CREATE INDEX IF NOT EXISTS inflight_open_idx
  ON inflight_ops (updated_at)
  WHERE status IN ('accepted', 'waiting_deploy', 'submitted', 'cancelling');

-- At most one OPEN deploy per account — a double-tapped deploy dedupes to it.
CREATE UNIQUE INDEX IF NOT EXISTS inflight_open_deploy_uq
  ON inflight_ops (account)
  WHERE kind = 'deploy' AND status IN ('accepted', 'waiting_deploy', 'submitted', 'cancelling');

-- At most one OPEN bundle per (account, EntryPoint nonce): two op variants spending one
-- nonce must never both drive — the loser can only revert validation and waste gas.
CREATE UNIQUE INDEX IF NOT EXISTS inflight_open_bundle_nonce_uq
  ON inflight_ops (account, op_nonce)
  WHERE kind = 'bundle' AND status IN ('accepted', 'waiting_deploy', 'submitted', 'cancelling');

-- At most one OPEN cancel per L1 nonce (orphan-nonce cancels included; account may be NULL).
CREATE UNIQUE INDEX IF NOT EXISTS inflight_open_cancel_nonce_uq
  ON inflight_ops (l1_nonce)
  WHERE kind = 'nonce_cancel' AND status IN ('accepted', 'submitted', 'cancelling');

-- Status lookup key: a terminal or open bundle row is findable by (account, name_hash).
CREATE INDEX IF NOT EXISTS inflight_account_name_idx
  ON inflight_ops (account, name_hash) WHERE kind = 'bundle';
