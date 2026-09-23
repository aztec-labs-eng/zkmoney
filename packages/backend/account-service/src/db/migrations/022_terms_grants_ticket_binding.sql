-- Ticket binding on the signed-terms ledger. A golden ticket buys ONE signup slot: at most one live
-- reduced grant may cite it (the partial unique index). `retired_at` marks a grant whose ticket moved
-- to another name after its NameClaim lapsed and its holder lost the reservation, or whose name was
-- taken over by someone the ticket did not pay for; a retired row keeps its nonce (still unique) but
-- no longer counts against the reduced cap and is re-priced on its next sign. `consumed_at` marks a
-- grant whose terms nonce the RegistrationController burned: that registration happened, so the row
-- is never retired and counts against the cap for good. `last_deadline` is the latest signed
-- NameClaim deadline for the name (unix seconds, chain time); a ticket-bound grant always has one.
-- Table names are unqualified: the schema is per generation.
ALTER TABLE terms_grants
  ADD COLUMN IF NOT EXISTS ticket_nullifier BYTEA NULL REFERENCES golden_tickets(nullifier),
  ADD COLUMN IF NOT EXISTS retired_at       TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS consumed_at      TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS last_deadline    BIGINT NULL,
  ADD CONSTRAINT terms_grants_bound_deadline_chk
    CHECK (ticket_nullifier IS NULL OR last_deadline IS NOT NULL);

CREATE UNIQUE INDEX IF NOT EXISTS terms_grants_live_ticket_idx
  ON terms_grants (ticket_nullifier)
  WHERE ticket_nullifier IS NOT NULL AND retired_at IS NULL;

-- The account the ticket first bound a grant to.
ALTER TABLE golden_tickets ADD COLUMN IF NOT EXISTS user_address TEXT NULL;
