-- The wallet picks a NameClaim's nonce, so no two rows may hold one: a second signature over a
-- pending nonce could be burned on L1 before its holder registers. A row is live until
-- PgClaimStore.cleanupExpired deletes it, so the index covers every row.
--
-- past_nonces holds the nonces a row replaced. The row is refused them, so a replayed request
-- cannot move it back.
ALTER TABLE domain_claims ADD COLUMN IF NOT EXISTS past_nonces NUMERIC[] NOT NULL DEFAULT '{}';
CREATE UNIQUE INDEX IF NOT EXISTS domain_claims_nonce_idx ON domain_claims (nonce);
