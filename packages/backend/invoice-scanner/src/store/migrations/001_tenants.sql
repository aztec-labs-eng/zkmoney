-- A tenant is one business and one accounts-payable mailbox. `id` is the credential subject the
-- gate recovers, so every row in this database is reachable only by the tenant that owns it.
CREATE TABLE IF NOT EXISTS tenants (
  id           TEXT        PRIMARY KEY,
  mailbox      TEXT        NOT NULL,
  display_name TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  disabled_at  TIMESTAMPTZ
);

-- One tenant per mailbox: two tenants scanning the same inbox would each hold half its history.
CREATE UNIQUE INDEX IF NOT EXISTS tenants_mailbox_idx ON tenants (mailbox);

-- Scan cursor and health, split from `tenants` because it is written on every scan while the
-- tenant row is written once.
--
-- history_id is Gmail's, a uint64 — TEXT, because it does not fit a BIGINT everywhere it travels
-- and is never compared as a number here. It advances only on a scan that COMPLETED: a failed scan
-- leaves the cursor where it was, so the next run re-covers the gap rather than skipping it.
--
-- consecutive_failures is the alerting signal (a mailbox whose token lapsed fails every scan);
-- it resets to 0 on success, so a single flake is not a page.
CREATE TABLE IF NOT EXISTS tenant_sync_state (
  tenant_id            TEXT        PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
  history_id           TEXT,
  last_scan_started_at TIMESTAMPTZ,
  last_scan_ok_at      TIMESTAMPTZ,
  last_error           TEXT,
  consecutive_failures INT         NOT NULL DEFAULT 0,
  -- Held for the duration of one scan. A second trigger inside a live lease is refused rather than
  -- queued, so two scans cannot walk the same history window concurrently.
  scan_lease_until     TIMESTAMPTZ
);
