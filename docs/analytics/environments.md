# Metrics environments

Hosted wallet and campaign metrics have two destinations: staging for development, previews, and staging deployments; production for released products. Wallet, campaign, and paylink-page metrics share one PostHog project within each destination. The selected blockchain network and Vite's production build mode do not determine the metrics environment.

All existing data belongs to staging. Production starts with separate databases and a separate PostHog project. Environment separation is based on deployment configuration; event timestamps do not select or exclude an environment.

## Routing

| Producer | Staging destination | Production destination |
| --- | --- | --- |
| Hosted wallet, including error reports and paylink lifecycle events | Same-origin `/svc/usage`, through the staging proxy to staging `zkmoney-api` and its Postgres database | Same-origin `/svc/usage`, through the production proxy to production `zkmoney-api` and its Postgres database |
| Campaign browser pings and reports | `https://wallet.staging.zk.money/svc/usage` | `https://wallet.zk.money/svc/usage` |
| Paylink landing beacon | Every host except `paylink.zk.money` uses the staging wallet proxy | `paylink.zk.money` uses the production wallet proxy |
| Campaign facts | Dev and staging campaign databases forward to staging PostHog when enabled | The production campaign database forwards facts to production PostHog |

The wallet edge admits unauthenticated `POST /svc/usage/events` and `POST /svc/usage/error-reports` on its exact configured wallet hostname. This lets campaign pings, campaign reports, and paylink landing beacons reach ingestion while wallet and preview pages remain protected. Other methods and service paths remain gated, including those two paths on wallet preview hosts and the bare CloudFront hostname. Campaign previews send metrics to the canonical staging wallet proxy, even when their campaign API uses production. The proxy still requires CloudFront’s origin credential, checks its route allowlist, and adds the environment’s ingest key server-side; the API retains its validation, rate limits, and export allowlists. No client ingest key, cookie, or basic-auth header is needed.

Campaign databases remain operational databases for their respective deployments. This change does not combine their users, invitations, or credentials. Error reports remain in the appropriate analytics Postgres database. When that environment’s capture key is configured, a durable worker forwards sanitized copies as `error_reported`. Raw diagnostics and stored client report IDs stay in Postgres; each exported report has its own random identity. See [Error reports](./dashboards.md#error-reports-ult-827) for export policy, recovery, backfill, and retention. Wallet consent, demo suppression, anonymous IDs, event/property allowlists, paylink peppers, and the delayed/coarsened paylink export still apply.

## Configuration

The API derives its destination from `OBSIDION_TIER`: only `prod` selects production. Campaign Lambda functions receive `CAMPAIGN_ENV` from Terraform, with the same mapping. Local runs default to staging; unknown tiers are rejected. Lambda facts forwarding refuses to run without its tier.

| Variable | Use |
| --- | --- |
| `POSTHOG_STAGING_API_KEY` | Capture token for dev and staging deployments. Unset disables optional local forwarding; hosted worker readiness fails. |
| `POSTHOG_PRODUCTION_API_KEY` | Capture token for production deployments. Required for hosted worker readiness. |
| `POSTHOG_HOST` | Capture host for this deployment, normally `https://us.i.posthog.com` or `https://eu.i.posthog.com`. Defaults to US. |
| `POSTHOG_STAGING_HOST`, `POSTHOG_PRODUCTION_HOST` | Optional environment-specific overrides of the capture host. |
| `POSTHOG_STAGING_PROJECT_ID` | Staging project ID for verification and dashboard seeding. |
| `POSTHOG_PRODUCTION_PROJECT_ID` | New production project ID for verification and dashboard seeding. |
| `VITE_METRICS_ENVIRONMENT` | `staging` or `production`, selected explicitly by hosted wallet deployment tooling. Campaign builds default to staging. |
| `VITE_ZKMONEY_API_URL` | Wallet analytics endpoint; absent keeps wallet analytics disabled. Hosted wallets use `/svc/usage`. Builds with an explicit metrics environment require absolute overrides to use that tier's wallet proxy, or a localhost proxy for development. The reserved `http://analytics.e2e.invalid` endpoint is accepted only for staging wallet tests and cannot be published. |

Store PostHog values under `/obsidion/<staging|prod>/zkmoney-api/` in SSM. The dedicated hosted campaign worker reads its selected token, project ID, environment-specific host, and `POSTHOG_HOST` directly from that path on every invocation. `FACTS_SSM_REGION` is explicit on the worker, normally `eu-west-2`, while the hosted campaign runs in `us-east-1`. Campaign-secret PostHog values are ignored by the worker; its database and unrelated secrets remain in the campaign secret. Local/dev API tasks retain opt-in environment/secret configuration. Tokens stay server-side and out of Terraform state.

Both PostHog senders stamp `metrics_environment` from deployment configuration. Client properties cannot override it. Forwarding uses the selected environment’s records and normal cursors, without a release-date filter. Campaign `--reset` replays that environment’s facts. Paylink exports keep their privacy delay and day-truncated timestamps.

For wallet builds with an explicit `VITE_METRICS_ENVIRONMENT`, the Vite plugin validates the resolved environment, including dotenv overrides, and emits `metrics-target.json`. Wallet builds without that setting retain their configured analytics URL and emit no metrics metadata; they cannot pass hosted publish checks. This preserves the existing desktop build configuration. Campaign builds always apply the checks. Publish commands check this file before uploading a bundle, including cached PR artifacts. A staging bundle cannot be published as production, and a production bundle cannot be published as a preview. Local development rejects a production metrics target. The campaign also requires `VITE_CAMPAIGN_ENV=prod` for a production metrics build.

## Deployment and verification

1. Use the existing PostHog project for staging and a separate project for production. Record both project IDs.
2. Configure separate staging and production databases and ingest keys. Keep current wallet analytics and campaign data in staging; use empty production databases for launch.
3. Keep the selected PostHog token and project ID in the environment's existing SSM path. The worker requires both; no campaign-secret copy or Lambda refresh is required for token rotation. The optional environment-specific host overrides `POSTHOG_HOST`, which overrides the US ingestion default.
4. Use the normal campaign deployment. Staging pushes to `next` run one ordered workflow; production follows the protected release-tag path. Infrastructure provisions or pauses the schedule, the backend job deploys all Lambdas and runs migrations under a separate code-deploy role, a dedicated-worker dry run checks readiness, then infrastructure rechecks the deployed code digest and readiness before enabling the Terraform-owned schedule. Selecting either infrastructure or backend runs this entire sequence. Frontend-only publishing leaves the schedule alone. The coordinated infrastructure/backend release intentionally requires successful facts readiness and activation before frontend publishing. A metrics-only configuration failure blocks that frontend publish and marks the campaign release failed; frontend-only dispatch does not run this gate.
5. Missing SSM configuration, database/task errors, or a changed code digest stop activation. Both initial and subsequent failed deployments leave forwarding paused after the provisioning phase. After the first activation, normal deployments retain the missing-success alarm while forwarding is paused, including failures in builds, code updates, migrations or readiness. Initial provisioning has no absence alarm until activation. A pause lasting two hourly periods therefore remains detectable; notifications still require configured and verified alarm actions. Retry the normal deployment after correcting the cause. The existing cursors catch up over successive hourly runs; do not reset them for rollout or recovery.
6. Verify staging first and repeat through the production release. The deploy verifies the schedule's target, state, rate, payload, and delivery-failure configuration. Observing a scheduled run and PostHog ingestion is a separate rollout check described below; successful invocation delivery is not proof of forwarding.

```sh
# Read-only: compares both analytics databases, ingest keys, proxy routes, and PostHog destinations.
# Also checks campaign dev/staging/prod facts forwarding against the wallet destinations.
pnpm metrics:check
pnpm metrics:check --require-forwarding
```

The command uses AWS profiles `zkmoney-dev`, `zkmoney-staging`, and `zkmoney-prod`. Wallet SSM reads use `AWS_REGION` (default `eu-west-2`). Campaign Lambda and secret reads use `us-east-1` for staging/production and `eu-west-2` for dev; `METRICS_CAMPAIGN_AWS_REGION` overrides the campaign region. Override individual profiles with `METRICS_AWS_PROFILE_DEV`, `METRICS_AWS_PROFILE_STAGING`, and `METRICS_AWS_PROFILE_PROD`. It reads SSM, Secrets Manager, and Lambda configuration without printing secret values. Hosted checks use `launch-campaign-facts-<env>`, its actual secret reference and `FACTS_SSM_REGION`, and the same four SSM parameters as the runtime. Stale campaign-secret PostHog values do not participate. It prints the selected SSM region and project ID; the database destination is compared without printing it. Campaign database checks use the Lambda's selected RDS Proxy destination when enabled, otherwise `DATABASE_URL`. `--require-forwarding` requires both wallet and campaign forwarding in staging and production; intentionally disabled dev forwarding is allowed. A successful check compares configured tokens and project IDs; it does not authenticate those tokens against PostHog. Confirm ingestion in the intended projects during the smoke check.

The existing `validate-secrets.sh` deployment gate also validates each tier's usage proxy, ingest-key mirror, and PostHog configuration. During initial provisioning it defers a missing database URL and an absent optional `web-wallet/PROXY_ROUTES` value. A configured proxy must still pass all route and key checks. The cross-environment command above requires configured database destinations and wallet proxies.

Terraform manages one hourly Scheduler schedule per hosted environment, targeting `launch-campaign-facts-<env>` with `{"lcwTask":"lcw.facts-forward","argv":[]}`. The deployment preflight adopts a single existing Scheduler schedule and moves it to the dedicated monitoring group; duplicate schedules or legacy EventBridge rules stop deployment for reconciliation. A successful dry run lists eligible facts without sending, moving cursors, or emitting the live success heartbeat. The paylink export runs hourly in the API and retains its approximately 24-hour delay.

## Campaign delivery diagnostic

The edge fix requires a staging infrastructure apply through `iac/zkmoney-app`; publishing a campaign or wallet bundle does not update the CloudFront function. Keep `basic_auth_required` enabled and keep both KVS credentials. After the apply, run this check from an operator shell. It sends the campaign's credential-free, CORS-simple POST shape with an intentionally invalid body. The expected API validation errors prove that both requests passed the edge and proxy authentication without adding analytics rows or error reports. They do not prove database writes or PostHog ingestion.

```sh
# Repeat for the preview flavor under test:
# Standard staging: CAMPAIGN_ORIGIN=https://pr-<PR-number>.launch.staging.zk.money
# Prod-backed: CAMPAIGN_ORIGIN=https://launch-pr-<PR-number>.preview.zk.money
CAMPAIGN_ORIGIN=https://launch.staging.zk.money node --input-type=module <<'JS'
const origin = process.env.CAMPAIGN_ORIGIN
const wallet = "https://wallet.staging.zk.money"
for (const [path, expectedError] of [["events", "invalid event"], ["error-reports", "invalid report"]]) {
  const response = await fetch(`${wallet}/svc/usage/${path}`, {
    method: "POST",
    credentials: "omit",
    keepalive: true,
    headers: { "content-type": "text/plain", origin },
    body: "{}",
    signal: AbortSignal.timeout(15000),
  })
  const body = await response.text()
  if (response.status !== 400 || JSON.parse(body).error !== expectedError) {
    throw new Error(`${path}: expected API validation error, got HTTP ${response.status}`)
  }
  console.log(`${path}: edge and proxy authentication passed`)
}
for (const url of [wallet, origin]) {
  const response = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(15000) })
  if (response.status !== 401 || !response.headers.has("www-authenticate")) {
    throw new Error(`${url}: expected the page's basic-auth challenge, got HTTP ${response.status}`)
  }
  console.log(`${url}: page remains password-protected`)
}
JS
```

A `401` with `WWW-Authenticate: Basic realm="zk.money wallet"` on either POST reproduces ULT-976: the edge still challenges campaign traffic. A JSON `401` from ingestion indicates a mismatched ingest key. A `403`, `404`, `429`, or `503` requires checking the WAF/origin gate, route configuration, rate limit, or credentials respectively. Run this check at most once per minute: invalid report requests count against the report rate limit. `HEAD /svc/usage/events` still returns `401` by design and cannot test the POST exemption. Browser fetch promises can still reject because the proxy exposes no CORS response headers; the campaign suppresses that rejection so navigation and error reporting remain nonblocking.

### Verify stored and forwarded campaign events

Use separate, short UTC windows for the canonical staging campaign and the preview flavor under test: a standard staging preview at `https://pr-<PR-number>.launch.staging.zk.money`, or a prod-backed preview at `https://launch-pr-<PR-number>.preview.zk.money`. Both preview flavors send browser metrics to the canonical staging wallet proxy. If validating both, give each preview its own window. Record each URL, deployed commit, start/end times, and actions in the rollout evidence. In a browser, authenticate to the selected campaign page, reload once, and perform a name-availability check. Inspect the actual requests: destination `wallet.staging.zk.money`, method `POST`, content type `text/plain`, no cookies or authorization headers, and no `session_id` in event bodies. The source page's basic-auth session must not supply credentials to metrics requests. Do not add a run identifier, tag, address, or URL to an event to correlate the check.

For each window, query staging analytics Postgres with read-only access. Set `start` and `end` to the recorded UTC times in psql. Confirm the expected event counts increased and the event bodies contain only their existing closed properties. Check an explicit Report submission separately in `error_reports` if exercising that path; reports have their own identifier and export policy.

```sql
SELECT event, count(*) AS events,
       count(*) FILTER (WHERE session_id IS NOT NULL) AS identified_events
FROM events
WHERE platform = 'campaign-web'
  AND created_at >= :'start'::timestamptz
  AND created_at < :'end'::timestamptz
GROUP BY event
ORDER BY event;
```

Then query the configured staging PostHog project, allowing for its ingestion delay. This query in its SQL editor shows the relevant rows; replace the timestamps with the same window, allowing a few seconds after its end for the API's batch flush.

```sql
SELECT timestamp, event, distinct_id, properties.source, properties.page, properties.status
FROM events
WHERE properties.platform = 'campaign-web'
  AND properties.metrics_environment = 'staging'
  AND event IN ('campaign_landing_view', 'campaign_name_checked')
  AND timestamp >= toDateTime('YYYY-MM-DD HH:MM:SS')
  AND timestamp < toDateTime('YYYY-MM-DD HH:MM:SS')
ORDER BY timestamp
```

Confirm `distinct_id = 'anonymous'`, the expected properties, and both browser actions in staging. Check the production project for any `metrics_environment = 'staging'` rows in those windows; there must be none. Record database and PostHog counts for each source URL. Anonymous pings cannot uniquely identify a test visit, so use a quiet window and compare counts before and after; report concurrent traffic as a limit on attribution. A fetch dispatch, HTTP `204`, or PostHog capture API success alone is insufficient. If Postgres has the events but PostHog does not, inspect zkmoney-api's selected capture configuration and forwarding failures; the campaign facts schedule is a separate path.

## Dashboards

Use the same checked-in dashboard specification in both projects. The environment argument is mandatory, including dry runs. The CLI prints the environment, API host, and project ID before making requests.

```sh
cd packages/backend/zkmoney-api
pnpm posthog:seed --env staging --dry
pnpm posthog:seed --env staging
pnpm posthog:seed --env production --dry
pnpm posthog:seed --env production
```

Provide `POSTHOG_PERSONAL_API_KEY` with dashboard/insight read and write permissions restricted to the intended projects. Environment-specific `POSTHOG_STAGING_PERSONAL_API_KEY` and `POSTHOG_PRODUCTION_PERSONAL_API_KEY` override it. The private API uses `POSTHOG_API_HOST` (`https://us.posthog.com` by default), or `POSTHOG_STAGING_API_HOST` / `POSTHOG_PRODUCTION_API_HOST`. Match the projects' regions. Personal keys are operator credentials and do not belong in the application secrets.

## Pause forwarding

Pause campaign facts through Terraform with `facts_schedule_enabled=false` and `facts_absence_alarm_enabled=true` to retain monitoring; keep credential values and cursors intact. Raw Terraform and direct `iac/scripts/tf.sh` applies default both controls to false, disabling scheduling and removing missing-success detection unless the monitoring flag is passed explicitly. Only the normal deployment script reads prior outputs and preserves monitoring automatically. Resume through the normal deployment so readiness is checked before activation. In-flight or already queued Lambda invocations may finish after the schedule is paused. Unsetting the selected SSM token causes hosted readiness and executions to fail; it is not a successful paused run. Wallet exports can still be paused by unsetting their selected token and reloading their service configuration.
