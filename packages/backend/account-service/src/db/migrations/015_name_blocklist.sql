-- Names /domain/sign always refuses, regardless of who asks or whether they are reserved — the
-- operator-curated deny list (registration-fee.md: a claim issues only when "the name is unclaimed
-- in both registries and not blocked"). No code path writes this table; an operator seeds it
-- directly.
CREATE TABLE IF NOT EXISTS name_blocklist (
  name_hash  BYTEA       PRIMARY KEY,
  reason     TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
