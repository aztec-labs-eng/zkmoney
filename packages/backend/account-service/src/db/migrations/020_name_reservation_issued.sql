-- When the holder's NameClaim was signed. Null while a hold exists whose sign never finished;
-- reset when another key takes the name over. Outlives domain_claims' retention, so a
-- reservation can be proven for the hold's whole life.
ALTER TABLE name_reservations ADD COLUMN IF NOT EXISTS issued_at TIMESTAMPTZ;
