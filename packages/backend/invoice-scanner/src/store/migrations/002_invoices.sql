-- One row per (tenant, Gmail message). Re-scanning a message overwrites what was FOUND and never
-- what the tenant DECIDED — payment state, the proof, and first_seen_at survive a re-scan.
--
-- The verification verdict and the classifier's reading are stored as separate, independently
-- absent columns. Neither is ever collapsed into the other: an amount the classifier read out of a
-- body is not an amount a proof binds to a signed message, and a schema that could not tell them
-- apart would make the API unable to either.
CREATE TABLE IF NOT EXISTS invoices (
  tenant_id             TEXT        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  gmail_message_id      TEXT        NOT NULL,
  gmail_thread_id       TEXT,
  -- The From domain the invoice is payable to. Joins to payee_history; not necessarily the DKIM
  -- signing domain, which is why alignment is its own column.
  payee_domain          TEXT        NOT NULL,
  subject               TEXT,
  from_address          TEXT,
  received_at           TIMESTAMPTZ NOT NULL,

  -- DKIM, as a discriminated value. 'absent' (no signature) is not 'fail' (a signature that did
  -- not verify): one is a sender that never signed, the other is evidence.
  dkim_status           TEXT        NOT NULL,
  dkim_signing_domain   TEXT,
  dkim_selector         TEXT,
  dkim_aligned          BOOLEAN,
  dkim_detail           TEXT,
  -- Which gateway repair made the body hash verify. NULL means none was needed, or none worked;
  -- repair_attempted separates those two.
  repair_attempted      BOOLEAN     NOT NULL DEFAULT FALSE,
  repair_applied        TEXT,

  -- What the classifier read. NUMERIC, never a float: read back with ::text so the exact decimal
  -- the sender wrote is what the wallet renders.
  parsed_amount         NUMERIC,
  parsed_currency       TEXT,
  parsed_reference      TEXT,
  parsed_due_date       DATE,
  -- The classifier's score margin over the best different candidate, and the size of the candidate
  -- set. A score, not money — hence a float, and hence not NUMERIC.
  classifier_margin     DOUBLE PRECISION,
  classifier_candidates INT,

  -- What a proof binds, written by the prover service. Null until proven, and never inferred from
  -- the parsed columns.
  proven_amount         NUMERIC,
  proven_currency       TEXT,
  proof_reference       TEXT,
  proven_at             TIMESTAMPTZ,

  payment_state         TEXT        NOT NULL DEFAULT 'unpaid',
  paid_tx_reference     TEXT,
  paid_at               TIMESTAMPTZ,

  first_seen_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (tenant_id, gmail_message_id),

  CONSTRAINT invoices_dkim_status_ck
    CHECK (dkim_status IN ('pass', 'fail', 'absent', 'error')),
  CONSTRAINT invoices_payment_state_ck
    CHECK (payment_state IN ('unpaid', 'paid', 'ignored')),
  -- An amount without its currency is unpayable, in both directions and for both readings.
  CONSTRAINT invoices_parsed_currency_ck
    CHECK ((parsed_amount IS NULL) = (parsed_currency IS NULL)),
  CONSTRAINT invoices_proven_currency_ck
    CHECK ((proven_amount IS NULL) = (proven_currency IS NULL)),
  -- Paid means a wallet transaction exists. Without this the digest could show a settled row that
  -- nobody can trace to a payment.
  CONSTRAINT invoices_paid_reference_ck
    CHECK (payment_state <> 'paid' OR (paid_tx_reference IS NOT NULL AND paid_at IS NOT NULL))
);

-- The digest: one tenant, filtered by state, newest first. gmail_message_id is in the key so the
-- keyset cursor is total when two messages share a timestamp.
CREATE INDEX IF NOT EXISTS invoices_digest_idx
  ON invoices (tenant_id, payment_state, received_at DESC, gmail_message_id DESC);

-- Joins each row to the tenant's history with that payee.
CREATE INDEX IF NOT EXISTS invoices_payee_idx ON invoices (tenant_id, payee_domain);
