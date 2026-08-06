-- X-session subjects are `x_` || base64url(sha256(numeric X id)). For launch signup, that durable
-- subject gets one domain-claim reservation regardless of the requested name hash. App-Attest
-- subjects keep the existing (key_id, name_hash) ledger shape.
--
-- Dedupe first so the unique index can build even if an x_ subject already holds rows for several
-- names (the quota is what stops that going forward): keep one row per subject (an issued grant if
-- any, else the earliest) and drop the rest. A no-op when each x_ subject already holds at most one.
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
