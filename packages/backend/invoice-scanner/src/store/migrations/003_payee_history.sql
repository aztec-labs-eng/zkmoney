-- How often this tenant has paid this domain, so the digest can separate a first-time payee from a
-- known one. That distinction has no other producer: `invoices` holds one row per message and
-- cannot answer "have we ever paid these people" without this running count.
--
-- Written only by the mark-paid path, and only when that path actually transitions a row to paid —
-- a repeated mark of an already-paid invoice must not inflate the count that the wallet uses to
-- decide a payee is familiar.
CREATE TABLE IF NOT EXISTS payee_history (
  tenant_id     TEXT        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  payee_domain  TEXT        NOT NULL,
  paid_count    INT         NOT NULL DEFAULT 0,
  first_paid_at TIMESTAMPTZ,
  last_paid_at  TIMESTAMPTZ,
  PRIMARY KEY (tenant_id, payee_domain)
);
