-- X-session subjects are `x_` || base64url(sha256(numeric X id)). For launch signup,
-- that durable subject gets one domain-claim reservation regardless of the requested
-- name hash. App-Attest subjects keep the existing (key_id, name_hash) ledger shape.
CREATE UNIQUE INDEX IF NOT EXISTS domain_claims_x_subject_quota_idx
  ON domain_claims (key_id)
  WHERE left(key_id, 2) = 'x_';
