---
title: Cloud-console error-report read contract
---

# Cloud-console error-report read contract

zkmoney-api owns the `error_reports` table. A console reads reports only through the `cloud_console_error_reports` view, with a separate restricted login for each database. This document describes version 1 of that read contract. The machine-readable form is [`packages/backend/zkmoney-api/src/db/cloud-console-read-contract.v1.json`](../packages/backend/zkmoney-api/src/db/cloud-console-read-contract.v1.json). The provider tests compare a real database with that file. The contract does not change report ingestion or report forwarding.

The version number is `CLOUD_CONSOLE_READ_CONTRACT_VERSION` in [`src/errorReportPolicy.ts`](../packages/backend/zkmoney-api/src/errorReportPolicy.ts).

## Projection

The view lists these columns in this order:

| Column | PostgreSQL type | Nullable | Representation |
| --- | --- | --- | --- |
| `id` | `bigint` | no | Decimal string. Values can exceed the JavaScript safe-integer range. |
| `title` | `text` | no | |
| `message` | `text` | no | |
| `detail` | `text` | yes | |
| `context` | `text` | yes | |
| `session_id` | `text` | yes | |
| `platform` | `text` | yes | |
| `app_version` | `text` | yes | |
| `user_agent` | `text` | yes | |
| `created_at` | `timestamp with time zone` | no | Microsecond precision. A consumer that converts it to a JavaScript `Date` loses the microseconds, so read it as text. |
| `report_environment` | `text` | no | `staging` or `production`. Always equals the database's policy environment. |

PostgreSQL reports every view column as nullable. The Nullable column above describes the values. `report_environment` is nullable in `error_reports`, but the view's join with the policy row removes NULL values.

The view is defined `WITH (security_barrier = true)`. It excludes the forwarding columns (`posthog_*`), the reporting device description `env` that migration 009 stores, and any column that a migration adds to `error_reports` in the future. A new column is visible to consumers only after a contract change.

`error_reports_environment_created_id_idx` indexes `error_reports (report_environment, created_at DESC, id DESC)` for newest-first pages within one environment.

## Visibility policy

- `cloud_console_policy` holds at most one row. The row names the environment that an operator verified for the database: `staging` or `production`.
- A report is visible only when its `report_environment` equals the policy environment. Unclassified legacy rows (NULL) and rows of the other environment are not visible.
- A report is visible only while `created_at >= statement_timestamp() - INTERVAL '90 days'`.
- These rules apply to every query on the view: lists, aggregates, and reads of one report by ID.
- If the policy row is missing, the view returns no rows.

The 90-day window controls read visibility only. Expired rows stay in `error_reports` until an operator deletes them. `ERROR_REPORT_RETENTION_DAYS` in `src/errorReportPolicy.ts` has the same value. `test/cloudConsoleReadContract.test.ts` fails if the constant, the contract file, and the view definition differ.

## Reader login

Each database gets its own login named `cloud-console-error-report-reader-<database-id>`, where `<database-id>` uses `a-z`, `0-9` and `-`. PostgreSQL limits role names to 63 bytes and the provisioner rejects longer names, so `<database-id>` is 1–29 characters. The login is separate from the `zkmoney_api` ingest role and the `zkmoney_reporting` paylink reporting role.

The reader holds exactly these privileges:

- `CONNECT` on its database.
- `USAGE` on schema `public`.
- `SELECT` on `cloud_console_error_reports`, without grant option.

It has no other relation, column, sequence, or schema privilege, no `CREATE` or `TEMP` on the database, no `EXECUTE` on non-system routines, and no role memberships. Its attributes are `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`. Its password does not expire (`VALID UNTIL 'infinity'`). The provisioner keeps an existing positive `CONNECTION LIMIT` and refuses `CONNECTION LIMIT 0`, which blocks every login.

The reader login has these settings:

| Setting | Value | Reason |
| --- | --- | --- |
| `default_transaction_read_only` | `on` | Sessions start read-only. |
| `statement_timeout` | `3s` | Bounds each query. |
| `log_statement`, `log_min_duration_statement`, `log_min_error_statement`, `log_parameter_max_length`, `log_parameter_max_length_on_error`, `log_min_duration_sample`, `log_statement_sample_rate` | `none`, `-1`, `panic`, `0`, `0`, `-1`, `0` | Report text and search terms are not written to the database log. |

These are the reader's only settings in its database. A setting made with `ALTER ROLE ... IN DATABASE` takes precedence over a role-wide setting, so the provisioner removes every other role-wide setting of the reader and every setting of the reader in its database. It does not change the reader's settings in other databases.

The provisioner sets the role comment to `cloud-console:<host>:<database>:<environment>`. It refuses to use an existing role whose comment differs from that value.

## Database-wide effects of provisioning

[`iac/scripts/cloud-console-reader.sh`](../iac/scripts/cloud-console-reader.sh) makes two changes that affect every login in the database:

- `REVOKE CREATE ON SCHEMA public FROM PUBLIC`. PostgreSQL 15 and later already use this default in new databases. `iac/scripts/rds-bootstrap.sh` grants the service role `ALL ON SCHEMA public` directly, so `zkmoney_api` can still run migrations.
- `REVOKE TEMP ON DATABASE <database> FROM PUBLIC`. A login without its own `TEMP` grant can no longer create temporary tables in that database. zkmoney-api does not use temporary tables. Before provisioning, list the database's logins and grant `TEMP` directly to any login that needs it, for example an analyst login that is a member of `zkmoney_reporting`.

The provisioner does not revoke `CONNECT` or schema `USAGE` from PUBLIC. A reader can connect to another database on the same server, but it has no privilege on that database's view.

The provisioner's privilege check includes grants made to PUBLIC. A later migration, extension, or grant can expose a new object through PUBLIC, so run the provisioner again after such a change. It fails and names the object if the reader can reach more than the view.

## Migration prerequisites

- PostgreSQL 15 or later. The provisioner uses `has_parameter_privilege` and relies on `GRANT SET ON PARAMETER`. The RDS parameter group family is `postgres16`.
- Required migrations: `002_error_reports.sql`, `008_error_report_delivery.sql` (adds `report_environment`), `011_cloud_console_read_model.sql`, `011a_cloud_console_index.sql` and `011b_cloud_console_index_check.sql`. The runner [`src/db/migrate.ts`](../packages/backend/zkmoney-api/src/db/migrate.ts) applies every file in lexical order on each deploy.
- The runner sends each file as one query on one session, with no surrounding transaction. PostgreSQL runs a multi-statement query as one transaction, and `CREATE INDEX CONCURRENTLY` cannot run inside a transaction. Keep `011a` a single statement. Do not concatenate migration files or wrap them in a transaction.
- An interrupted concurrent build leaves an invalid index. `IF NOT EXISTS` in `011a` then skips it, as it skips an index of the same name with another definition. `011b` compares the index's `pg_get_indexdef` with the definition above and stops the runner with `cloud-console index is invalid or differs from its definition`. To recover, stop the migration process, run `DROP INDEX CONCURRENTLY public.error_reports_environment_created_id_idx` outside a transaction as the index owner, and run the migrations again.
- `011` grants `pg_database_owner` `SELECT WITH GRANT OPTION` on the view and `SELECT, INSERT, UPDATE` on `cloud_console_policy`. This lets the database owner provision readers without superuser.

## Provisioning a reader

Run the provisioner after the migrations, once per database, as a database administrator. The administrator needs `CREATEROLE`, ownership of the database, and `SET` privilege on the superuser-context logging parameters above (`GRANT SET ON PARAMETER ... TO <administrator>`, run by a superuser). The script reads `VERIFIED_REPORT_ENVIRONMENT`, `PGHOST`, `PGDATABASE`, `PGUSER`, `PGSSLROOTCERT`, `CLOUD_CONSOLE_READER_ROLE` and `CLOUD_CONSOLE_READER_PASSWORD`, and connects with `sslmode=verify-full`. Set `VERIFIED_REPORT_ENVIRONMENT` only after verifying the database's origin; the script does not infer it.

The script runs one transaction. It refuses to:

- change an existing classification;
- use an existing role reserved for another database or environment;
- use a role with `SUPERUSER`, `REPLICATION` or `BYPASSRLS`, memberships, or owned objects;
- use a role with `CONNECTION LIMIT 0`;
- continue when the administrator cannot set the logging settings;
- continue when the reader has a setting the administrator may not reset. `RESET ALL` skips such a parameter; a superuser must reset it.

It commits only if the final privilege check passes. It removes a view grant option that the administrator granted. A grant option granted by the view owner must be revoked by that owner before the script is run again. Reclassifying a database is a separate manual operation.

The Postgres suite models the administrator as a `NOSUPERUSER CREATEROLE` database owner that a superuser granted `SET` on the logging parameters. On RDS, `iac/scripts/rds-bootstrap.sh` creates the database as the master user, so the master user owns it. The master user has `rds_superuser`, not superuser, and whether it can set those parameters on RDS PostgreSQL 16 has not been verified. The first provisioner run as the master user in each environment is therefore an external acceptance check. If the privilege is missing, the script stops with `Administrator cannot set reader logging defaults` and changes nothing.

Running the provisioner against staging or production, storing the reader credential, and opening the network path are operational steps outside this contract.

### Exit status

- `0`: the transaction committed.
- `3`: nothing was committed. The script refused an input before it started `psql`, or PostgreSQL rejected a statement.
- Any other status: the outcome is unknown. `psql` exits `2` when the connection fails or is lost, which can happen during `COMMIT`. A signal to the script gives `128 + n`.

`psql` itself exits `3` when it is interrupted, even after `COMMIT`, so the script reports a signal it receives as an unknown outcome. A `SIGINT` sent only to the `psql` process, not to the script's process group, still gives `3`.

### Reader password handling

The provisioner never sends the reader password to PostgreSQL. `ALTER ROLE ... PASSWORD` with a plain password would put the password into the SQL text, which the server can write to its log (see the Notes in PostgreSQL's `ALTER ROLE` documentation). The script instead derives a SCRAM-SHA-256 verifier in Python from `CLOUD_CONSOLE_READER_PASSWORD` and sends `ALTER ROLE ... PASSWORD '<verifier>'`. PostgreSQL stores a password in this format as given. The verifier uses a new random 16-byte salt and 4096 iterations, the same values PostgreSQL 16 uses when it hashes a password itself. The script generates all SQL, including the verifier, before it starts `psql`, so a failure sends nothing to the server. It also turns off shell tracing, which would otherwise print the password.

Before hashing, the script prepares the password as PostgreSQL 16's `pg_saslprep` does:

- An ASCII password is used as given.
- Otherwise, non-ASCII spaces become a space and characters that are commonly mapped to nothing are removed. If the result is empty, or contains a prohibited, unassigned (Unicode 3.2) or incorrectly mixed right-to-left character, the password is used as given. PostgreSQL checks these conditions before normalization. Otherwise the result is normalized with NFKC.

Python's `stringprep` tables match PostgreSQL's tables for every code point. The password must be valid UTF-8; the script refuses anything else before it prints any SQL. libpq applies the same preparation when it logs in, so `psql` accepts any valid UTF-8 password. Other clients may differ: node-postgres 8.21, the version in this repository, maps spaces and applies NFKC but does not fall back to the unchanged password in the cases above, and older versions apply no preparation. Every client handles an ASCII password the same way, so generate reader passwords from ASCII characters.

The verifier is still sensitive. With a leaked verifier, an attacker can test password guesses offline, and with a leaked verifier and a captured login exchange, an attacker can log in as the reader ([RFC 5802, section 9](https://www.rfc-editor.org/rfc/rfc5802#section-9)). The `ALTER ROLE` statement, and so the verifier, can be recorded wherever the administrator session records statement text: in the server log when `log_statement` includes it, when it runs longer than `log_min_duration_statement` (500 ms in the RDS parameter group), when the statement itself fails, and by extensions or monitoring that capture SQL text. The script does not change the administrator session's logging settings. Use a long random password so that offline guessing is not practical, and rotate the password if a verifier is exposed.

## Changing the contract

Review any change to the view, the policy table, the index, the provisioner, or the contract file together with the provider tests.

- Compatible changes keep version 1: a new index, or a new nullable column appended to the view. Update the contract file and this document in the same change. Consumers must select columns by name, so an appended column does not change their results.
- Breaking changes need a new version: removing, renaming or retyping a column; changing nullability or representation; changing the environment rule or the retention window; changing the reader's privileges, settings or naming.
- A breaking change adds a new view and a new contract file, such as `cloud-console-read-contract.v2.json`, next to version 1. Keep the version 1 view and its grants until no deployed console release reads them, then remove them in a separate change. Changing the version number alone does not make a breaking change safe.

## Tests

- `pnpm --filter @obsidion/zkmoney-api test` checks that the constants, the contract file, the view SQL and the provisioner agree. It needs no Docker or network.
- `pnpm --filter @obsidion/zkmoney-api test:pg` starts a disposable Postgres 16 container and needs Docker and `python3`. It covers:
  - fresh install, upgrade and replay through the real runner, interrupted concurrent index builds, and a same-named index with another definition;
  - the view shape, environment/NULL/expiry visibility, and reader privileges and denials against every other relation;
  - the provisioner's refusals, including a `NOSUPERUSER CREATEROLE` database owner, and a reprovisioned reader with an expired password, a connection limit, or database-specific settings, checked on a new login;
  - the script's exit status for refused inputs, a rejected statement, a connection terminated mid-transaction and a signal. These tests run the script with a `psql` on `PATH` that runs the container's `psql`, so the script's TLS settings are not exercised;
  - the reader password handling: SCRAM logins from outside the container's trusted loopback with wrong and rotated passwords denied, password preparation checked through libpq, and a server log with statement, duration and error logging that holds no password.

  `ZKMONEY_API_TEST_DB_PORT` (default `5436`) and `ZKMONEY_API_TEST_DB_CONTAINER` (default `zkmoney-api-test-db`) select the host port and container name.
- CI runs `test:pg` in the Postgres workflow through `@obsidion/ci-postgres`. A change to the provisioner script selects that suite.

## Source

The read model was ported from `aztec-labs-eng/obsidion-wallet` commit `2ac305189938b885808c9c496ee9951868a585c3`. The migrations were renumbered from 009 to 011 because the passkey telemetry migrations use 009 and 010.

| Path | Source path | Change |
| --- | --- | --- |
| `packages/backend/zkmoney-api/src/db/migrations/011_cloud_console_read_model.sql` | `…/migrations/009_cloud_console_read_model.sql` | None (SHA-256 `b3d52b59cee28df56d3773843bcad1ceb1802f9a1878c4a4a0157e7f98b5984d`) |
| `packages/backend/zkmoney-api/src/db/migrations/011a_cloud_console_index.sql` | `…/migrations/009a_cloud_console_index.sql` | None (SHA-256 `d52af5640d1d5581a52370054754a9abc6b300e820c882b51984a2682581ebbf`) |
| `packages/backend/zkmoney-api/src/db/migrations/011b_cloud_console_index_check.sql` | `…/migrations/009b_cloud_console_index_check.sql` | Also compares the index definition |
| `iac/scripts/cloud-console-reader.sh` | same path | Migration number in one comment; sends a SCRAM-SHA-256 verifier instead of the password; turns off shell tracing; removes the password expiry and refuses `CONNECTION LIMIT 0`; removes other reader settings; generates the SQL before starting `psql`; defined exit status |
| `packages/backend/zkmoney-api/test/pg/provision.test.ts` | `packages/backend/cloud-console-api/test/pg/provision.test.ts` | Database names and URL helpers; the role-reuse case asserts the reservation error; adds the exit-status and administrator-reset cases |
| `packages/backend/zkmoney-api/test/pg/index.test.ts` | `packages/backend/cloud-console-api/test/pg/index.test.ts` | Migration file names and URL helper; adds the same-named index cases |
| `packages/backend/zkmoney-api/test/pg/provisioner.ts` | `packages/backend/cloud-console-api/test/pg/provisioner.ts` and `setup.ts` | Uses the zkmoney-api test container; `createReportDatabase` creates the extra databases; `runProvisioner` runs the script itself |
