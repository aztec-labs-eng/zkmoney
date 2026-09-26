#!/usr/bin/env bash
set -euo pipefail
# Tracing would print the reader password.
set +x

# Run as a database administrator after ingest migrations. This command does not infer provenance.
# The administrator needs CREATEROLE, ownership of the database, and SET privilege on the
# superuser-context logging parameters below. Migration 011 gives the database owner the view and
# policy-table privileges it grants onward. Every statement runs in one transaction that fails
# closed: nothing is kept unless the final privilege assertions pass. A stray grant on another
# relation, or a grant option on the view this administrator did not grant, aborts the run naming
# it; revoke it as that relation's owner.
#
# Exit status: 0 when the transaction committed. 3 when nothing was committed: an input was refused before psql
# started, or PostgreSQL rejected a statement. Any other status leaves the outcome unknown: psql's 2 when the
# connection fails or is lost, possibly during COMMIT, and 128 + n after signal n.
refuse() { echo "$1" >&2; exit 3; }
[ -n "${VERIFIED_REPORT_ENVIRONMENT:-}" ] || refuse "Set VERIFIED_REPORT_ENVIRONMENT to staging or production after verifying database provenance"
[ -n "${PGHOST:-}" ] || refuse "PGHOST is required"
[ -n "${PGDATABASE:-}" ] || refuse "PGDATABASE is required"
[ -n "${PGUSER:-}" ] || refuse "PGUSER is required"
[ -n "${PGSSLROOTCERT:-}" ] || refuse "PGSSLROOTCERT must name the RDS CA bundle"
[ -n "${CLOUD_CONSOLE_READER_ROLE:-}" ] || refuse "Use a unique cloud-console-error-report-reader-<database-id> login per database"
[ -n "${CLOUD_CONSOLE_READER_PASSWORD:-}" ] || refuse "A separate reader password is required"
case "$VERIFIED_REPORT_ENVIRONMENT" in staging|production) ;; *) refuse "VERIFIED_REPORT_ENVIRONMENT must be staging or production" ;; esac
export PGSSLMODE=verify-full

# The password stays in the environment: psql receives only a SCRAM-SHA-256 verifier, so the password never
# appears in SQL text, server logs or process arguments. All SQL is generated before psql starts.
sql="$(python3 - <<'PY'
import base64, hashlib, hmac, os, re, secrets, stringprep, unicodedata
def literal(value): return "'" + value.replace("'", "''") + "'"
role = os.environ['CLOUD_CONSOLE_READER_ROLE']
if len(role) > 63 or not re.fullmatch(r'cloud-console-error-report-reader-[a-z0-9-]{1,40}', role):
    raise SystemExit('Invalid per-database reader role name')
if not re.fullmatch(r'[a-zA-Z0-9_.-]+', os.environ['PGDATABASE']) or not re.fullmatch(r'[a-zA-Z0-9_.:-]+', os.environ['PGHOST']):
    raise SystemExit('Invalid database identity')
ident = '"' + role + '"'
database = '"' + os.environ['PGDATABASE'].replace('"', '""') + '"'

def saslprep(password):
    # PostgreSQL 16's pg_saslprep (src/common/saslprep.c). It checks the mapped characters before NFKC, not the
    # normalized result. None means PostgreSQL hashes the password unchanged.
    if password.isascii():
        return password
    mapped = ''.join(' ' if stringprep.in_table_c12(c) else '' if stringprep.in_table_b1(c) else c for c in password)
    if not mapped:
        return None
    prohibited = (stringprep.in_table_c12, stringprep.in_table_c21_c22, stringprep.in_table_c3, stringprep.in_table_c4,
                  stringprep.in_table_c5, stringprep.in_table_c6, stringprep.in_table_c7, stringprep.in_table_c8,
                  stringprep.in_table_c9, stringprep.in_table_a1)
    if any(check(c) for c in mapped for check in prohibited):
        return None
    if any(stringprep.in_table_d1(c) for c in mapped) and (
            any(stringprep.in_table_d2(c) for c in mapped)
            or not (stringprep.in_table_d1(mapped[0]) and stringprep.in_table_d1(mapped[-1]))):
        return None
    return unicodedata.normalize('NFKC', mapped)

def scram_sha_256(password, salt, iterations):
    # PostgreSQL's scram_build_secret (src/common/scram-common.c); ALTER ROLE stores this format as given.
    salted = hashlib.pbkdf2_hmac('sha256', password, salt, iterations)
    stored_key = hashlib.sha256(hmac.digest(salted, b'Client Key', 'sha256')).digest()
    server_key = hmac.digest(salted, b'Server Key', 'sha256')
    b64 = lambda value: base64.b64encode(value).decode('ascii')
    return 'SCRAM-SHA-256$%d:%s$%s:%s' % (iterations, b64(salt), b64(stored_key), b64(server_key))

try:
    password = os.environb[b'CLOUD_CONSOLE_READER_PASSWORD'].decode('utf-8')
except UnicodeDecodeError:
    raise SystemExit('The reader password must be valid UTF-8')
prepared = saslprep(password)
verifier = scram_sha_256((password if prepared is None else prepared).encode('utf-8'), secrets.token_bytes(16), 4096)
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
# A positive limit is an operator's connection budget and is kept; 0 blocks every login.
print("DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=" + literal(role) + " AND rolconnlimit = 0) THEN RAISE EXCEPTION 'Reader role has CONNECTION LIMIT 0; set -1 or a positive limit with ALTER ROLE, then rerun'; END IF; END $$;")
print("DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=" + literal(role) + ") OR EXISTS (SELECT 1 FROM pg_shdepend d JOIN pg_roles r ON r.oid=d.refobjid WHERE r.rolname=" + literal(role) + " AND d.deptype='o') THEN RAISE EXCEPTION 'Reader has unexpected memberships or ownership'; END IF; END $$;")
print('COMMENT ON ROLE ' + ident + ' IS ' + literal(scope) + ';')
# An expiry belongs to the password being replaced.
print('ALTER ROLE ' + ident + " LOGIN NOCREATEDB NOCREATEROLE NOINHERIT VALID UNTIL 'infinity' PASSWORD " + literal(verifier) + ';')
print('REVOKE CREATE ON SCHEMA public FROM PUBLIC;')
print('REVOKE TEMP ON DATABASE ' + database + ' FROM PUBLIC;')
print('REVOKE ALL ON DATABASE ' + database + ' FROM ' + ident + ';')
print('REVOKE ALL ON SCHEMA public FROM ' + ident + ';')
print('REVOKE GRANT OPTION FOR SELECT ON cloud_console_error_reports FROM ' + ident + ';')
print('GRANT CONNECT ON DATABASE ' + database + ' TO ' + ident + ';')
print('GRANT USAGE ON SCHEMA public TO ' + ident + ';')
print('GRANT SELECT ON cloud_console_error_reports TO ' + ident + ';')
# A setting for this role in this database takes precedence over the role-wide ones, so none may remain.
print('ALTER ROLE ' + ident + ' RESET ALL;')
print('ALTER ROLE ' + ident + ' IN DATABASE ' + database + ' RESET ALL;')
for key, value in settings.items():
    print('ALTER ROLE ' + ident + ' SET ' + key + ' = ' + literal(value) + ';')
# RESET ALL skips parameters the administrator may not set.
print("DO $$ DECLARE extra text; BEGIN SELECT string_agg(DISTINCT split_part(s.setting, '=', 1), ', ') INTO extra"
      " FROM pg_db_role_setting d CROSS JOIN unnest(d.setconfig) AS s(setting)"
      " WHERE d.setrole = (SELECT oid FROM pg_roles WHERE rolname=" + literal(role) + ")"
      " AND (d.setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database())"
      " OR (d.setdatabase = 0 AND split_part(s.setting, '=', 1) NOT IN (" + ", ".join(literal(k) for k in settings) + ")));"
      " IF extra IS NOT NULL THEN RAISE EXCEPTION 'Reader has settings the administrator cannot reset: %; reset them as a superuser', extra; END IF; END $$;")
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
)" || exit 3
# psql also exits 3 when interrupted, possibly after COMMIT, so a signal to this script makes the outcome unknown.
signalled=0
trap 'signalled=129' HUP
trap 'signalled=130' INT
trap 'signalled=143' TERM
status=0
printf '%s\n' "$sql" | psql --no-psqlrc --set ON_ERROR_STOP=1 || status=$?
[ "$signalled" -eq 0 ] || exit "$signalled"
exit "$status"
