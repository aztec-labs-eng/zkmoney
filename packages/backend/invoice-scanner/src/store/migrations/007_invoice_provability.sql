-- Whether the proofs behind the row can close, decided at scan by the triage the extension's card
-- runs (mail-extension/src/prove/provability.ts): {"level": "full" | "partial" | "none", "reasons":
-- [...]}. NULL on a row scanned before the triage existed, or filed by a caller that did not run it.
-- The digest ranks full, partial, NULL, none, and sums only what is not none.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS provability JSONB;
