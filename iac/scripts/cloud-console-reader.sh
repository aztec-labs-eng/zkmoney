#!/usr/bin/env bash
set -euo pipefail

# Run as the database administrator after ingest migrations. This command does not infer provenance.
: "${VERIFIED_REPORT_ENVIRONMENT:?Set staging or production after verifying database provenance}"
: "${PGHOST:?PGHOST is required}"
: "${PGDATABASE:?PGDATABASE is required}"
: "${PGUSER:?PGUSER is required}"
: "${PGSSLROOTCERT:?PGSSLROOTCERT must name the RDS CA bundle}"
: "${CLOUD_CONSOLE_READER_PASSWORD:?A separate reader password is required}"
export PGSSLMODE=verify-full
case "$VERIFIED_REPORT_ENVIRONMENT" in staging|production) ;; *) exit 2 ;; esac

# Feed the password through stdin; do not put credentials in process arguments or shell tracing.
python3 - <<'PY' | psql --no-psqlrc --set ON_ERROR_STOP=1
import os
def literal(value): return "'" + value.replace("'", "''") + "'"
print("SET standard_conforming_strings = on;")
print("BEGIN;")
print('''DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cloud-console-error-report-reader') THEN
    CREATE ROLE "cloud-console-error-report-reader" LOGIN;
  END IF;
END $$;''')
print('ALTER ROLE "cloud-console-error-report-reader" NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD ' + literal(os.environ['CLOUD_CONSOLE_READER_PASSWORD']) + ';')
print('''DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname='cloud-console-error-report-reader') THEN
    RAISE EXCEPTION 'Reader role has unexpected memberships';
  END IF;
END $$;''')
print('REVOKE CREATE ON SCHEMA public FROM PUBLIC;')
print('REVOKE ALL ON SCHEMA public FROM "cloud-console-error-report-reader";')
print('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM "cloud-console-error-report-reader";')
print('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM "cloud-console-error-report-reader";')
print('GRANT USAGE ON SCHEMA public TO "cloud-console-error-report-reader";')
print('GRANT SELECT ON cloud_console_error_reports TO "cloud-console-error-report-reader";')
print('GRANT CONNECT ON DATABASE "' + os.environ['PGDATABASE'].replace('"','""') + '" TO "cloud-console-error-report-reader";')
print('ALTER ROLE "cloud-console-error-report-reader" SET default_transaction_read_only = on;')
print('ALTER ROLE "cloud-console-error-report-reader" SET statement_timeout = \'3s\';')
print('INSERT INTO cloud_console_policy (singleton, report_environment) VALUES (true, ' + literal(os.environ['VERIFIED_REPORT_ENVIRONMENT']) + ') ON CONFLICT (singleton) DO UPDATE SET report_environment = EXCLUDED.report_environment;')
print('COMMIT;')
PY
