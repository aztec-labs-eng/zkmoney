-- What a subject is entitled to when it registers a name. Written by the campaign through the
-- gated /domain/entitlements route; read on the sign path to decide which schedule SignedTerms
-- quotes. Keyed by the bootstrap address the credential gate recovers, so an entitlement follows
-- the person, not one name, and survives them picking a different tag.
--
-- One row per subject and add-only: a camp is reached, never lost, and the FIRST one recorded
-- stands (both camps earn the same schedule, so a later one changes nothing).
CREATE TABLE IF NOT EXISTS entitlements (
  subject    TEXT PRIMARY KEY,
  camp       TEXT NOT NULL,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
