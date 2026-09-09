-- One background proof of one invoice.
--
-- A job NAMES a message and never carries one. The raw email is re-fetched from Gmail for the job's
-- life and dropped when it ends, so there is no body column here and there must never be one: this
-- service stores metadata about mail, not mail.
--
-- The attempt and the result are separate tables on purpose. What a proof binds lands in
-- invoices.proven_*, written by the same transition that marks the job proven; a row here that
-- failed is an attempt that failed, and can never be mistaken for a total.
CREATE TABLE IF NOT EXISTS proof_jobs (
  id                  TEXT        PRIMARY KEY,
  tenant_id           TEXT        NOT NULL,
  gmail_message_id    TEXT        NOT NULL,
  state               TEXT        NOT NULL DEFAULT 'queued',
  -- Counted on every claim, so a job that keeps failing stops instead of retrying forever.
  attempts            INT         NOT NULL DEFAULT 0,
  queued_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at          TIMESTAMPTZ,
  finished_at         TIMESTAMPTZ,
  error               TEXT,

  -- The circuit's own figure: minor units, as the `amount` public input published it. NUMERIC and
  -- read back with ::text, like every other amount here.
  proven_amount_minor NUMERIC,
  proven_currency     TEXT,
  proof_reference     TEXT,

  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),

  FOREIGN KEY (tenant_id, gmail_message_id)
    REFERENCES invoices (tenant_id, gmail_message_id) ON DELETE CASCADE,

  CONSTRAINT proof_jobs_state_ck CHECK (state IN ('queued', 'proving', 'proven', 'failed')),
  -- Proven means all three arrived together. An amount without its currency and its proof is not a
  -- result anybody may read.
  CONSTRAINT proof_jobs_proven_ck CHECK (
    state <> 'proven' OR (proven_amount_minor IS NOT NULL
                          AND proven_currency IS NOT NULL
                          AND proof_reference IS NOT NULL)),
  -- A failed job says why, because the digest shows it to the person who clicked Prove.
  CONSTRAINT proof_jobs_failed_ck CHECK (state <> 'failed' OR error IS NOT NULL)
);

-- One live job per invoice: a second click joins the first rather than paying for the same proof
-- twice. Proving is minutes of CPU, so this is the difference between a queue and a stampede.
CREATE UNIQUE INDEX IF NOT EXISTS proof_jobs_live_idx
  ON proof_jobs (tenant_id, gmail_message_id) WHERE state IN ('queued', 'proving');

-- The digest's per-row lookup: the newest job for one message.
CREATE INDEX IF NOT EXISTS proof_jobs_invoice_idx
  ON proof_jobs (tenant_id, gmail_message_id, queued_at DESC);

-- The runner's claim: the oldest queued job, whichever tenant it belongs to.
CREATE INDEX IF NOT EXISTS proof_jobs_queue_idx
  ON proof_jobs (queued_at) WHERE state = 'queued';
