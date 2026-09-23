-- Migration 019 allowed multiple grants for one name. Do not silently invalidate an issued bearer
-- token to make this index build: the operator must choose which grant remains active. Migration
-- 023 supplies ids and revoked_at first, so a failed deploy can be repaired without deleting rows.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM name_grants
    WHERE revoked_at IS NULL
    GROUP BY name_hash
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'migration 024: duplicate active name grants; revoke extras before retrying';
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS name_grants_active_name_hash_idx
  ON name_grants (name_hash)
  WHERE revoked_at IS NULL;
