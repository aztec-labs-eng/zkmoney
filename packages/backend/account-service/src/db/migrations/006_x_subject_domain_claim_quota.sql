-- X-session subjects are `x_` || base64url(sha256(numeric X id)). For launch signup, that durable
-- subject gets one domain-claim reservation regardless of the requested name hash. App-Attest
-- subjects keep the existing (key_id, name_hash) ledger shape.
--
-- Dedupe before indexing: if the pre-fix bug over-issued (one x_ subject holding rows for several
-- names) the unique index below could not build. Keep one row per x_ subject (an issued grant if
-- any, else the earliest) and drop the rest, so the index always builds; a no-op when the invariant
-- already holds (the pre-launch case).
DELETE FROM domain_claims
WHERE ctid IN (
  SELECT ctid FROM (
    SELECT ctid, row_number() OVER (
             PARTITION BY key_id
             ORDER BY (status = 'issued') DESC, created_at ASC, name_hash ASC
           ) AS rn
    FROM domain_claims
    WHERE left(key_id, 2) = 'x_'
  ) ranked
  WHERE rn > 1
);

CREATE UNIQUE INDEX IF NOT EXISTS domain_claims_x_subject_quota_idx
  ON domain_claims (key_id)
  WHERE left(key_id, 2) = 'x_';
