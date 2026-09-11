#!/usr/bin/env bash
set -euo pipefail

# Run as the database administrator after ingest migrations. This command does not infer provenance.
: "${VERIFIED_REPORT_ENVIRONMENT:?Set staging or production after verifying database provenance}"
: "${PGHOST:?PGHOST is required}"
: "${PGDATABASE:?PGDATABASE is required}"
: "${PGUSER:?PGUSER is required}"
: "${PGSSLROOTCERT:?PGSSLROOTCERT must name the RDS CA bundle}"
: "${CLOUD_CONSOLE_READER_ROLE:?Use a unique cloud-console-error-report-reader-<database-id> login per database}"
: "${CLOUD_CONSOLE_READER_PASSWORD:?A separate reader password is required}"
export PGSSLMODE=verify-full
case "$VERIFIED_REPORT_ENVIRONMENT" in staging|production) ;; *) exit 2 ;; esac

# Feed the password through stdin; do not put credentials in process arguments or shell tracing.
python3 - <<'PY' | psql --no-psqlrc --set ON_ERROR_STOP=1
import os, re
def literal(value): return "'" + value.replace("'", "''") + "'"
role = os.environ['CLOUD_CONSOLE_READER_ROLE']
if len(role) > 63 or not re.fullmatch(r'cloud-console-error-report-reader-[a-z0-9-]{1,40}', role):
    raise SystemExit('Invalid per-database reader role name')
if not re.fullmatch(r'[a-zA-Z0-9_.-]+', os.environ['PGDATABASE']) or not re.fullmatch(r'[a-zA-Z0-9_.:-]+', os.environ['PGHOST']):
    raise SystemExit('Invalid database identity')
ident = '"' + role + '"'
scope = 'cloud-console:' + os.environ['PGHOST'] + ':' + os.environ['PGDATABASE'] + ':' + os.environ['VERIFIED_REPORT_ENVIRONMENT']
print("SET standard_conforming_strings = on;")
print("BEGIN;")
print("DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=" + literal(role) + " AND shobj_description(oid, 'pg_authid') IS DISTINCT FROM " + literal(scope) + ") THEN RAISE EXCEPTION 'Reader role is not reserved for this database'; END IF; END $$;")
print("SELECT 'CREATE ROLE " + ident + " LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=" + literal(role) + ")\\gexec")
print('COMMENT ON ROLE ' + ident + ' IS ' + literal(scope) + ';')
print('ALTER ROLE ' + ident + ' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD ' + literal(os.environ['CLOUD_CONSOLE_READER_PASSWORD']) + ';')
print("DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=" + literal(role) + ") OR EXISTS (SELECT 1 FROM pg_shdepend d JOIN pg_roles r ON r.oid=d.refobjid WHERE r.rolname=" + literal(role) + " AND d.deptype='o') THEN RAISE EXCEPTION 'Reader has unexpected memberships or ownership'; END IF; END $$;")
print('REVOKE CREATE ON SCHEMA public FROM PUBLIC;')
print('REVOKE ALL ON SCHEMA public FROM ' + ident + ';')
print('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ' + ident + ';')
print('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ' + ident + ';')
print('GRANT USAGE ON SCHEMA public TO ' + ident + ';')
print('GRANT SELECT ON cloud_console_error_reports TO ' + ident + ';')
print('GRANT CONNECT ON DATABASE "' + os.environ['PGDATABASE'].replace('"','""') + '" TO ' + ident + ';')
for key, value in {'default_transaction_read_only':'on', 'statement_timeout':'3s', 'log_statement':'none', 'log_min_duration_statement':'-1', 'log_min_error_statement':'panic', 'log_parameter_max_length':'0', 'log_parameter_max_length_on_error':'0', 'log_min_duration_sample':'-1', 'log_statement_sample_rate':'0'}.items():
    print('ALTER ROLE ' + ident + ' SET ' + key + ' = ' + literal(value) + ';')
print('INSERT INTO cloud_console_policy (singleton, report_environment) VALUES (true, ' + literal(os.environ['VERIFIED_REPORT_ENVIRONMENT']) + ') ON CONFLICT (singleton) DO UPDATE SET report_environment = EXCLUDED.report_environment;')
print('COMMIT;')
PY
