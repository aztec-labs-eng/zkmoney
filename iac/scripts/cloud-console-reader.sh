#!/usr/bin/env bash
set -euo pipefail

# Run as a database administrator after ingest migrations. This command does not infer provenance.
# The administrator needs CREATEROLE, ownership of the database, and SET privilege on the
# superuser-context logging parameters below. Migration 009 gives the database owner the view and
# policy-table privileges it grants onward. Every statement runs in one transaction that fails
# closed: nothing is kept unless the final privilege assertions pass. A stray grant on another
# relation, or a grant option on the view this administrator did not grant, aborts the run naming
# it; revoke it as that relation's owner.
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
database = '"' + os.environ['PGDATABASE'].replace('"', '""') + '"'
scope = 'cloud-console:' + os.environ['PGHOST'] + ':' + os.environ['PGDATABASE'] + ':' + os.environ['VERIFIED_REPORT_ENVIRONMENT']
settings = {'default_transaction_read_only': 'on', 'statement_timeout': '3s', 'log_statement': 'none', 'log_min_duration_statement': '-1', 'log_min_error_statement': 'panic', 'log_parameter_max_length': '0', 'log_parameter_max_length_on_error': '0', 'log_min_duration_sample': '-1', 'log_statement_sample_rate': '0'}
print("SET standard_conforming_strings = on;")
print("BEGIN;")
print("LOCK TABLE cloud_console_policy IN EXCLUSIVE MODE;")
print("DO $$ DECLARE classified text; BEGIN SELECT report_environment INTO classified FROM cloud_console_policy WHERE singleton; IF classified IS NOT NULL AND classified <> " + literal(os.environ['VERIFIED_REPORT_ENVIRONMENT']) + " THEN RAISE EXCEPTION 'Database is already classified as %; reclassification is a deliberate manual step', classified; END IF; END $$;")
print("DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=" + literal(role) + " AND shobj_description(oid, 'pg_authid') IS DISTINCT FROM " + literal(scope) + ") THEN RAISE EXCEPTION 'Reader role is not reserved for this database'; END IF; END $$;")
print("DO $$ DECLARE missing text; BEGIN SELECT string_agg(name, ', ') INTO missing FROM pg_settings WHERE name IN (" + ", ".join(literal(k) for k in settings) + ") AND context = 'superuser' AND NOT has_parameter_privilege(current_user, name, 'SET'); IF missing IS NOT NULL THEN RAISE EXCEPTION 'Administrator cannot set reader logging defaults: %', missing; END IF; END $$;")
print("SELECT 'CREATE ROLE " + ident + " LOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=" + literal(role) + ")\\gexec")
print("DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=" + literal(role) + " AND (rolsuper OR rolreplication OR rolbypassrls)) THEN RAISE EXCEPTION 'Reader role has superuser-only attributes'; END IF; END $$;")
print("DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=" + literal(role) + ") OR EXISTS (SELECT 1 FROM pg_shdepend d JOIN pg_roles r ON r.oid=d.refobjid WHERE r.rolname=" + literal(role) + " AND d.deptype='o') THEN RAISE EXCEPTION 'Reader has unexpected memberships or ownership'; END IF; END $$;")
print('COMMENT ON ROLE ' + ident + ' IS ' + literal(scope) + ';')
print('ALTER ROLE ' + ident + ' LOGIN NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD ' + literal(os.environ['CLOUD_CONSOLE_READER_PASSWORD']) + ';')
print('REVOKE CREATE ON SCHEMA public FROM PUBLIC;')
print('REVOKE TEMP ON DATABASE ' + database + ' FROM PUBLIC;')
print('REVOKE ALL ON DATABASE ' + database + ' FROM ' + ident + ';')
print('REVOKE ALL ON SCHEMA public FROM ' + ident + ';')
print('REVOKE GRANT OPTION FOR SELECT ON cloud_console_error_reports FROM ' + ident + ';')
print('GRANT CONNECT ON DATABASE ' + database + ' TO ' + ident + ';')
print('GRANT USAGE ON SCHEMA public TO ' + ident + ';')
print('GRANT SELECT ON cloud_console_error_reports TO ' + ident + ';')
for key, value in settings.items():
    print('ALTER ROLE ' + ident + ' SET ' + key + ' = ' + literal(value) + ';')
print('INSERT INTO cloud_console_policy (singleton, report_environment) VALUES (true, ' + literal(os.environ['VERIFIED_REPORT_ENVIRONMENT']) + ') ON CONFLICT (singleton) DO NOTHING;')
print("DO $$ DECLARE reader text := " + literal(role) + "; extra text; BEGIN"
      " IF NOT has_database_privilege(reader, current_database(), 'CONNECT') OR has_database_privilege(reader, current_database(), 'TEMP') OR has_database_privilege(reader, current_database(), 'CREATE')"
      " OR NOT has_schema_privilege(reader, 'public', 'USAGE') OR has_schema_privilege(reader, 'public', 'CREATE')"
      " OR NOT has_table_privilege(reader, 'public.cloud_console_error_reports', 'SELECT') THEN RAISE EXCEPTION 'Reader privileges are not exactly CONNECT, schema USAGE and view SELECT'; END IF;"
      " IF has_table_privilege(reader, 'public.cloud_console_error_reports', 'SELECT WITH GRANT OPTION') OR has_any_column_privilege(reader, 'public.cloud_console_error_reports', 'SELECT WITH GRANT OPTION') THEN RAISE EXCEPTION 'Reader can delegate the projection; revoke the grant option as the view owner'; END IF;"
      " SELECT string_agg(c.oid::regclass::text, ', ') INTO extra FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND ("
      " (c.relkind = 'S' AND has_sequence_privilege(reader, c.oid, 'USAGE, SELECT, UPDATE'))"
      " OR (c.relkind <> 'S' AND (has_table_privilege(reader, c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') OR has_any_column_privilege(reader, c.oid, 'INSERT, UPDATE, REFERENCES')"
      " OR (c.oid <> 'public.cloud_console_error_reports'::regclass AND (has_table_privilege(reader, c.oid, 'SELECT') OR has_any_column_privilege(reader, c.oid, 'SELECT'))))));"
      " IF extra IS NOT NULL THEN RAISE EXCEPTION 'Reader holds privileges beyond the projection: %', extra; END IF;"
      " SELECT string_agg(quote_ident(nspname), ', ') INTO extra FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' AND has_schema_privilege(reader, oid, 'CREATE');"
      " IF extra IS NOT NULL THEN RAISE EXCEPTION 'Reader can create schema objects: %', extra; END IF;"
      " SELECT string_agg(p.oid::regprocedure::text, ', ') INTO extra FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND has_function_privilege(reader, p.oid, 'EXECUTE');"
      " IF extra IS NOT NULL THEN RAISE EXCEPTION 'Reader can execute non-system routines: %; revoke unwanted EXECUTE grants as the routine owner', extra; END IF; END $$;")
print('COMMIT;')
PY
