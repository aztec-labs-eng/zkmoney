-- 001_create_users_and_name_bindings.sql
--
-- Four-table schema for the ENS gateway:
--   users           — immutable user identity, anchored on tagging public key (tpk_m)
--   l2_bindings     — per-rollup L2 address bindings (a user can exist on multiple rollups)
--   name_bindings   — mutable tag-to-user mapping (append-only history)
--   app_attest_keys — Apple App Attest device keys (one user can have multiple devices)

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

BEGIN;

-- ── Immutable user identity ─────────────────────────────────────────────────

CREATE TABLE users (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tagging_public_key        TEXT NOT NULL UNIQUE,
  spending_public_key       TEXT,
  viewing_key_node_xpriv    TEXT,
  refund_base_public_key    TEXT,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ── Per-rollup L2 address bindings ──────────────────────────────────────────

CREATE TABLE l2_bindings (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID        NOT NULL REFERENCES users(id),
  l2_address TEXT        NOT NULL,
  rollup_id  TEXT        NOT NULL,
  is_active  BOOLEAN     NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One active address per user per rollup
CREATE UNIQUE INDEX idx_l2_bindings_active
  ON l2_bindings (user_id, rollup_id) WHERE is_active = true;

-- Fast lookup by L2 address
CREATE INDEX idx_l2_bindings_address
  ON l2_bindings (l2_address) WHERE is_active = true;

-- ── Mutable tag bindings (append-only) ──────────────────────────────────────

CREATE TABLE name_bindings (
  name       TEXT        NOT NULL,
  user_id    UUID        NOT NULL REFERENCES users(id),
  is_active  BOOLEAN     NOT NULL DEFAULT true,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (name, created_at)
);

-- Only one active binding per tag name at a time
CREATE UNIQUE INDEX idx_name_bindings_active_name
  ON name_bindings (name) WHERE is_active = true;

-- Only one active binding per user at a time
CREATE UNIQUE INDEX idx_name_bindings_active_user
  ON name_bindings (user_id) WHERE is_active = true;

-- Fast user lookups by tag
CREATE INDEX idx_name_bindings_user_id
  ON name_bindings (user_id);

-- ── App Attest device keys ───────────────────────────────────────────────────

CREATE TABLE app_attest_keys (
  key_id     TEXT        PRIMARY KEY,
  user_id    UUID        NOT NULL REFERENCES users(id),
  public_key TEXT        NOT NULL,
  counter    INTEGER     NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_app_attest_keys_user_id
  ON app_attest_keys (user_id);

COMMIT;
