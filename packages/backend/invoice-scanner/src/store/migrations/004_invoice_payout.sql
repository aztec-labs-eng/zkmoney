-- The remittance block printed on the invoice, as parsed from the body the DKIM signature covers.
--
-- One JSONB column rather than six, because it is a parsed structure that is read whole and never
-- queried field by field: what the payout path wants is "what did this invoice say" or nothing.
--
-- Written by the scan loop with every other extraction result, so a re-scan of the same message
-- corrects it the same way a corrected total is corrected. The value alone authorises nothing --
-- the DKIM columns beside it decide whether the invoice was signed at all.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS parsed_payout JSONB;

-- What this tenant paid a payee last time, so a changed account number is visible rather than
-- silently followed. The single highest-value control against invoice fraud: a compromised supplier
-- mailbox sends a genuine, correctly signed invoice with someone else's IBAN on it, and only the
-- change is anomalous.
CREATE TABLE IF NOT EXISTS payee_accounts (
  tenant_id    TEXT        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  payee_domain TEXT        NOT NULL,
  iban         TEXT        NOT NULL,
  account_name TEXT,
  address      JSONB,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_paid_at TIMESTAMPTZ,
  PRIMARY KEY (tenant_id, payee_domain, iban)
);
