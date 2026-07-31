-- The paymaster sponsorship ledger is gone: sponsorship spend is bounded by the
-- sponsor itself (Pimlico policy) and the credential gate, not a per-grant ledger.
DROP TABLE IF EXISTS sponsorship_claims;
