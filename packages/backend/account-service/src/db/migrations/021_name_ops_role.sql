-- The operator Lambda connects through a NOLOGIN group created by rds-bootstrap.sh. It can append
-- blocklist rows, create grants and revoke grants, but cannot delete, un-revoke or touch any other
-- account-service data.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'account_service_name_ops') THEN
    RAISE EXCEPTION 'name-ops bootstrap role is missing; run iac/scripts/rds-bootstrap.sh first';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'name_grants'
       AND column_name = 'id'
  ) OR NOT EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'name_grants'
       AND column_name = 'revoked_at'
  ) THEN
    RAISE EXCEPTION 'name grant revocation migration 020 must be applied before name-ops';
  END IF;
END;
$$;

GRANT USAGE ON SCHEMA public TO account_service_name_ops;

GRANT SELECT (name_hash, reason) ON name_blocklist TO account_service_name_ops;
GRANT SELECT (id, token_hash, name_hash, revoked_at) ON name_grants TO account_service_name_ops;
GRANT INSERT (name_hash, reason) ON name_blocklist TO account_service_name_ops;
GRANT INSERT (id, token_hash, name_hash) ON name_grants TO account_service_name_ops;
GRANT UPDATE (revoked_at) ON name_grants TO account_service_name_ops;

-- Column grants stop the operator role changing a grant's identity or usage state. This trigger
-- makes revocation one-way even if that narrowly credentialed client tries arbitrary SQL.
CREATE OR REPLACE FUNCTION prevent_name_grant_unrevoke()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'name_grants.revoked_at is immutable once set';
  END IF;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_trigger
     WHERE tgname = 'name_grants_revocation_is_final'
       AND tgrelid = 'name_grants'::regclass
  ) THEN
    CREATE TRIGGER name_grants_revocation_is_final
      BEFORE UPDATE OF revoked_at ON name_grants
      FOR EACH ROW
      EXECUTE FUNCTION prevent_name_grant_unrevoke();
  END IF;
END;
$$;
