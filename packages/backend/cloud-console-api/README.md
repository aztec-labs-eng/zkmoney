# cloud-console-api

One Express service serves the console frontend and its authenticated API. It reads original error reports through the read-only `cloud_console_error_reports` projection owned by the ingest migrations. It does not ingest reports or forward them to another service.

## HTTP contract

Responses use the DTOs from `@obsidion/core/types` directly, without a wrapper. Errors are `{ "error": "<CloudConsoleErrorCode>" }` with a matching HTTP status. Authentication failures return 401. Unknown environments and sources return 404; configured disabled environments return 403. Database connection failures return 503 `unavailable`, and statement cancellation returns 503 `query_timeout`.

| Route | Response |
| --- | --- |
| `GET /auth/google?returnTo=/` | Google authorization redirect; only local return paths are accepted |
| `GET /auth/google/callback` | Validated session and local redirect |
| `GET /api/v1/session` | `CloudConsoleSession` with stable Google subject, expiry and CSRF token |
| `POST /auth/logout` | 204 and expired session cookie |
| `GET /api/v1/environments` | `CloudConsoleEnvironment[]` in server order |
| `GET /api/v1/environments/:environmentId/sources` | `CloudConsoleSourceDescriptor[]` |
| `GET /api/v1/environments/:environmentId/sources/:sourceId/records` | `CloudConsolePage`; accepts query filters except search |
| `POST /api/v1/environments/:environmentId/sources/:sourceId/search` | `CloudConsolePage`; accepts `CloudConsoleQuery` JSON |
| `GET /api/v1/environments/:environmentId/sources/:sourceId/records/:id` | Full source record or 404 |
| `POST /api/v1/environments/:environmentId/sources/:sourceId/summary` | `CloudConsoleSummary`; accepts `CloudConsoleQuery` JSON |

All API routes require a valid session. Every source operation resolves its environment and source again. POST routes also require the exact console `Origin` and `X-CSRF-Token` from the session response. Search text belongs only in JSON bodies. POST reads reject query parameters. No route accepts a browser-supplied database credential, AWS account or role ARN. The `/health` probe and static frontend assets contain no report data and remain public. The probe checks the service, independently of database availability.

## Authentication

`openid-client` handles authorization-code exchange with `openid email`, state, nonce and S256 PKCE. Signature verification is explicitly enabled with `enableNonRepudiationChecks`; the library also validates Google's issuer, the configured audience, expiry and nonce. The verified ID token must contain `email_verified === true` and exact `hd === "aztec-labs.com"`. Neither an email suffix nor the authorization URL's domain hint grants access. Google tokens are discarded after session creation. The app requests no refresh token. See [Google's OIDC documentation](https://developers.google.com/identity/openid-connect/openid-connect) and [openid-client's signature-verification option](https://github.com/panva/openid-client/blob/main/docs/functions/enableNonRepudiationChecks.md).

The browser transaction is an encrypted ten-minute cookie. A conditional DynamoDB write consumes its state once across all ECS tasks; DynamoDB TTL removes expired state hashes. The table holds no Google tokens or report data. A failed exchange requires a new login attempt. Callback failures clear the transaction cookie, leave any existing session cookie unchanged, and redirect to the frontend with the fixed `error` code `forbidden`, `unauthenticated` or `unavailable`.

The authenticated and encrypted `__Host-cloud-console-session` cookie uses Secure, HttpOnly, SameSite=Lax and Path=/. The absolute expiry is the earlier of one hour and the ID-token expiry. Protected requests revalidate its audience, issuer, lifetime and domain policy. All verified domain members may read all enabled environments. Switching environments does not change the session. Logout deletes the browser cookie; there is no individual server-side session revocation list. Removing a Workspace account can leave an existing session valid for up to one hour. Workspace administrators must configure app access and MFA. Immediate individual revocation requires a separate mechanism.

## Runtime configuration

Run `pnpm start` from this package with `CLOUD_CONSOLE_ORIGIN` set to the exact HTTPS origin, `CLOUD_CONSOLE_TRANSACTION_TABLE` set to the central DynamoDB table and `AWS_REGION` set to the hosting region. The port defaults to 5080. `CLOUD_CONSOLE_STATIC_DIR` defaults to `../../cloud-console/dist`; startup requires its `index.html`. The deployed image contains both the API and frontend release.

With `OBSIDION_SECRETS_SOURCE=aws`, the service fetches these exact central SSM SecureString parameters:

| Parameter | Value |
| --- | --- |
| `/cloud-console/GOOGLE_CLIENT_ID` | The single Google web OAuth client ID |
| `/cloud-console/GOOGLE_CLIENT_SECRET` | Its client secret |
| `/cloud-console/SESSION_KEYS` | JSON array of `{ "id": "key-id", "key": "32-byte-base64url-key" }`, current key first, maximum three keys |
| `/cloud-console/CURSOR_KEY` | At least 32 random bytes encoded as base64url |
| `/cloud-console/ENVIRONMENTS` | Registry JSON in display order |

For an isolated environment, unset the secret source or use `env`, and provide the same values with the `CLOUD_CONSOLE_` prefix, such as `CLOUD_CONSOLE_SESSION_KEYS`. Database secrets still come from SSM; tests inject a separate provider. There is no production authentication bypass or fake-login flag.

A registry entry has `id`, `label`, `enabled`, `reportEnvironment` (`staging` or `production`), `region`, `parameter`, and optional `roleArn`. IDs are independent of the verified report classification. The process validates and copies the registry at startup. Change the central registry and roll the API to add an environment; the frontend needs no rebuild. Central secrets and session keys also require a task roll. For key rotation, first distribute a ring that contains both old and new keys, then make the new key first on every task. Retain the old key through the maximum existing session lifetime before removing it.

Each reader SSM parameter contains JSON `{ "connectionString": "postgres://...", "ca": "PEM certificate bundle" }`. The connection string must contain no query parameters: TLS and timeout settings are enforced by the service. The certificate chain and the exact configured hostname are verified, including when the connection hostname is an IP address. Keep RDS private and supply a separate database login per environment.

Run ingest migrations, then `iac/scripts/cloud-console-reader.sh` as a database administrator with verified environment provenance and a distinct `CLOUD_CONSOLE_READER_ROLE` beginning with `cloud-console-error-report-reader-`, with a separate password for each database. The administrator does not need superuser. It needs CREATEROLE, ownership of the database, and SET privilege on the superuser-context logging parameters the script applies (`GRANT SET ON PARAMETER ... TO <administrator>` from a superuser); migration 009 gives the database owner grant-option SELECT on the view and write access to `cloud_console_policy`. The script serializes provisioning with a policy-table lock and runs one transaction: it refuses a database already classified for a different environment, a role bound to another database or classification, a role with SUPERUSER, REPLICATION or BYPASSRLS, or an administrator that cannot set the logging defaults, and it rolls back unless the reader ends with exactly CONNECT, schema USAGE and SELECT on the view, no privilege on other relations or sequences in any non-system schema, no CREATE in those schemas, no executable non-system function or procedure, and no table- or column-level grant option on the view. It revokes a grant option the administrator granted itself; one granted by the view owner must be revoked as that owner before rerunning. It revokes PUBLIC CREATE on schema `public` and PUBLIC TEMP on the database; both are database-wide, so every login without an explicit grant loses them. zkmoney-api uses no temporary objects. Grant TEMP explicitly to any other role that needs it before running the script. Isolation across databases is enforced by relation privileges; the script does not revoke PUBLIC CONNECT or schema USAGE on other databases. The script requires certificate-verified TLS and an RDS CA bundle. Store the resulting credential in the environment's restricted SSM path. Keep the paylink reporting role separate. Do not grant the reader ingest membership, table access or ownership. Running it with the RDS master user is an external acceptance check; the Postgres suite models that administrator as a NOSUPERUSER CREATEROLE database owner.

The privilege audit includes grants inherited through PUBLIC. Unexpected privileges abort provisioning and must be reviewed and revoked by the object owner, including default PUBLIC EXECUTE on routines. PostgreSQL system schemas and built-in routines remain available. This audit is a point-in-time check: repeat it after database extensions, migrations or grant changes; those can expose new objects through PUBLIC.

Reclassifying an existing database is a separate administrator-owned operation after verifying provenance and reviewing every existing reader credential. This provisioner never changes an established classification, including when creating a new reader login.

The AWS SDK refreshes assumed-role credentials. Each environment checks its SSM parameter version on demand at most once per minute and replaces only its own pool after a version change. Active operations finish before the previous pool closes. Credential lookup is bounded to five seconds; database connection and statement timeouts are three seconds. A failed lookup or database outage makes only that environment unavailable. Each pool allows three connections per task. With two environments, budget six steady-state connections per task, plus up to three temporary connections for each simultaneously rotating pool and ECS rollout overlap. Include ingestion and maintenance connections when choosing replica limits.

## Query and data policy

The view joins the administrator-provisioned environment policy and hides reports older than 90 days, including direct detail reads. An unprovisioned database returns no records. NULL and other-environment rows remain excluded. The projection excludes dormant forwarding state.

Source-native bigint identifiers and PostgreSQL timestamps remain strings, preserving microseconds. Authenticated cursors bind the environment, source, normalized filters, initial cutoff and final row tuple. An initial cutoff is not a transaction snapshot: concurrent commits with earlier timestamps and retention/deletion can change totals. Defaults are seven days and 50 rows; limits are 90 days and 100 rows. Literal title/message search requires at least three characters and escapes SQL wildcards. Missing metadata remains NULL. Summaries count submissions and return at most 20 contexts.

The initial index is `(report_environment, created_at DESC, id DESC)`. Migration 009a builds it concurrently in a separate, single-statement SQL file; do not concatenate migration files into one database query or wrap them in a transaction. Migration 009b rejects an invalid index left by an interrupted build. After stopping the failed migration process, the index owner can run `DROP INDEX CONCURRENTLY public.error_reports_environment_created_id_idx` outside a transaction and rerun migrations. Existing valid indexes are retained on replay. First-page p95 below one second and summaries below three seconds are deployment measurement targets. Capture representative query plans and latency alongside ingestion before adding indexes or enabling production. Small fixture tests establish correctness, not production performance.

Every response applies no-store, a restrictive CSP, no-referrer and MIME-sniffing protection. Scripts load only from the console origin; inline styles are allowed for the design-system components. There are no third-party analytics or replay integrations. Request observations contain only `event`, `time`, stable `viewer`, authorized `environment`, authorized `source`, fixed `action`, validated numeric `recordId`, fixed `outcome` and `durationMs`. Pool observations contain environment availability and connection counts. The service never logs request URLs, bodies, cookies, Google tokens, raw diagnostic fields or underlying database error messages. The provisioner disables statement, duration and parameter logging for reader logins. Verify CloudFront, ALB, WAF, database slow-query and audit logging settings before admitting real reports; upstream logging is outside the Express process.

## Checks

Run `pnpm build`, `pnpm test`, `pnpm test:pg` and `pnpm test:tls`. `pnpm build:bundle` produces the self-contained ESM `dist/app.js` (only optional `pg-native` is external); `pnpm test:bundle` starts a copy in a directory without dependencies and checks static assets, health and unauthenticated API rejection. The unit suite includes actual HTTP requests and locally signed RSA ID tokens exchanged through `openid-client`; no production authorization checks are skipped. The PostgreSQL read-model suite owns port 5438 and the `cloud-console-test-db` container. The separate TLS lifecycle suite owns port 5442 and `cloud-console-tls-test-db`, creates a temporary certificate, rotates a real password, rejects a hostname mismatch and verifies outage isolation. Both containers are disposable and require Docker; the TLS suite also requires OpenSSL.

The PostgreSQL read-model suite refuses a preexisting container with its fixture name and removes only the container it creates, including if setup fails. It creates disposable databases, provisions every reader through the script's own SQL, tests actual login grants, and replays migrations on clean and populated databases. Set `CLOUD_CONSOLE_PLAN_PATH` to retain its sample query plan. Run other shared-database report suites sequentially.

Local tests do not establish live Google app access, private routing, actual RDS certificate identity, external log suppression, edge origin restrictions or database provenance. Record those checks for each environment, enable staging first, and enable production only after its own access and routing checks pass. The API and Google identity service remain shared dependencies.
