# Metrics environments

Hosted wallet and campaign browser metrics have three ingest destinations: dev, staging, and production. Previews use staging; released products use production. The selected blockchain network and Vite's production build mode do not determine the metrics environment. Dev has its own analytics Postgres database; its server-side PostHog forwarding still uses the staging-named configuration fields, so use a distinct dev capture key and project when enabling it.

ULT-829 identified the original pre-release database as staging; historical dev events already sent there stay there. Dev and production use separate databases and PostHog projects; no historical events are copied. Environment separation is based on deployment configuration; event timestamps do not select or exclude an environment.

## Routing

| Producer | Dev destination | Staging destination | Production destination |
| --- | --- | --- | --- |
| Hosted wallet, including error reports and paylink lifecycle events | Same-origin `/svc/usage`, through the dev proxy to dev `zkmoney-api` and Postgres | Same-origin `/svc/usage`, through the staging proxy to staging `zkmoney-api` and Postgres | Same-origin `/svc/usage`, through the production proxy to production `zkmoney-api` and Postgres |
| Campaign browser pings and reports | `https://wallet.dev.zk.money/svc/usage` | `https://wallet.staging.zk.money/svc/usage` | `https://wallet.zk.money/svc/usage` |
| Paylink landing beacon and hop | No dev paylink landing host | Every host except `paylink.zk.money` uses the staging wallet proxy and forwards to `wallet.staging.zk.money` | `paylink.zk.money` uses the production wallet proxy and forwards to `wallet.zk.money` |
| Campaign facts | Dev RDS forwards with the dev tier's `POSTHOG_STAGING_*` values when enabled | Staging RDS forwards to staging PostHog when enabled | Production RDS forwards to production PostHog |

The wallet edge admits unauthenticated `POST /svc/usage/events` and `POST /svc/usage/error-reports` on its exact configured wallet hostname. This lets campaign pings, campaign reports, and paylink landing beacons reach ingestion without opening wallet or preview pages. While a tier's `basic-auth` key exists, other methods and service paths stay gated, including those two paths on wallet preview hosts and the bare CloudFront hostname. Once that key is deleted, every path on the tier's wallet alias and its `wallet-pr-<n>` previews is public; the prod-backed preview host uses its separate optional `preview-basic-auth` key. The retired campaign previews are no longer served; see [preview retirement](../../iac/docs/web-wallet-hosting.md#retire-campaign-preview-data) for deployed cleanup. The proxy still requires CloudFront’s origin credential, checks its route allowlist, and adds the environment’s ingest key server-side; the API retains its validation, rate limits, and export allowlists. No client ingest key, cookie, or basic-auth header is needed.

Campaign databases remain operational databases for their respective deployments. This change does not combine their users, invitations, or credentials. Error reports stay in the appropriate analytics Postgres database, and staff read them through the cloud-console. zkmoney-api does not export reports to PostHog, including when the environment’s capture key is configured. See [Error reports](./dashboards.md#error-reports-ult-827) for reading, retention and the dormant delivery schema. Wallet consent, demo suppression, anonymous IDs, event/property allowlists, paylink peppers, and the delayed/coarsened paylink export still apply.

## Configuration

The API derives its destination from `OBSIDION_TIER`: only `prod` selects production. The same mapping sets each error report’s `report_environment`. Campaign Lambda functions receive `CAMPAIGN_ENV` from Terraform, with the same mapping. Local runs default to staging; unknown tiers are rejected. Lambda facts forwarding refuses to run without its tier.

| Variable | Use |
| --- | --- |
| `POSTHOG_STAGING_API_KEY` | Capture token for dev and staging deployments. Unset disables staging forwarding. |
| `POSTHOG_PRODUCTION_API_KEY` | Capture token for production deployments. Unset disables production forwarding. |
| `POSTHOG_HOST` | Capture host for this deployment, normally `https://us.i.posthog.com` or `https://eu.i.posthog.com`. Defaults to US. |
| `POSTHOG_STAGING_HOST`, `POSTHOG_PRODUCTION_HOST` | Optional environment-specific overrides of the capture host. |
| `POSTHOG_STAGING_PROJECT_ID` | Staging project ID for verification and dashboard seeding. |
| `POSTHOG_PRODUCTION_PROJECT_ID` | New production project ID for verification and dashboard seeding. |
| `VITE_METRICS_ENVIRONMENT` | `dev`, `staging`, or `production`, selected explicitly by hosted wallet and campaign deployment tooling. Untargeted local campaign builds default to staging. |
| `VITE_ZKMONEY_API_URL` | Wallet analytics endpoint; absent keeps wallet analytics disabled. Hosted wallets use `/svc/usage`. Builds with an explicit metrics environment require absolute overrides to use that tier's wallet proxy, or a localhost proxy for development. The reserved `http://analytics.e2e.invalid` endpoint is accepted only for staging wallet tests and cannot be published. |

Store API values under `/obsidion/<dev|staging|prod>/zkmoney-api/` in SSM. The dedicated hosted campaign facts worker reads its tier's capture key, project ID, and `POSTHOG_<ENVIRONMENT>_HOST` override or shared `POSTHOG_HOST` directly from that tree in `eu-west-2` on every invocation. It reads the facts UUID key from `/obsidion/<tier>/launch-campaign-facts/FACTS_UUID_KEY` in the same region. The dev API task and local campaign forwarder use the campaign secret or local environment for capture settings; the API task reads its UUID key from SSM. Tokens stay server-side. The project IDs are not credentials.

Both PostHog senders stamp `metrics_environment` from deployment configuration. Client properties cannot override it. Forwarding uses the selected environment’s records and normal cursors, without a release-date filter. Campaign `--reset` replays facts after each stream's UUID adoption floor; `--reset --include-legacy` also replays earlier facts. Paylink exports keep their privacy delay and day-truncated timestamps, and move their cursor only over batches PostHog acknowledged (see [Paylink export delivery and recovery](./dashboards.md#paylink-export-delivery-and-recovery)).

For wallet builds with an explicit `VITE_METRICS_ENVIRONMENT`, the `@obsidion/metrics-policy` Vite plugin validates the resolved environment, including dotenv overrides, and emits `metrics-target.json`. Wallet builds without that setting retain their configured analytics URL and emit no metrics metadata; they cannot pass hosted publish checks. This preserves the existing desktop build configuration. Campaign builds always apply the checks. Publish commands check this file before uploading a bundle, including cached PR artifacts. A staging bundle cannot be published as production, and a production bundle cannot be published as a preview. Local development rejects a production metrics target. The campaign also requires `VITE_CAMPAIGN_ENV=prod` for a production metrics build.

## Deployment and verification

1. Use the existing PostHog project for staging and a separate project for production. Record both project IDs.
2. Configure separate staging and production databases and ingest keys. Keep current wallet analytics and campaign data in staging; use empty production databases for launch.
3. Set `POSTHOG_STAGING_API_KEY` and `POSTHOG_STAGING_PROJECT_ID` to the existing staging project’s values, and `POSTHOG_PRODUCTION_API_KEY` and `POSTHOG_PRODUCTION_PROJECT_ID` to the production project’s values. Seed the API values with `iac/scripts/seed-secrets.sh <staging|prod>` and set matching values in each campaign secret. Dev/staging campaign forwarding uses the staging token when enabled. The former `POSTHOG_API_KEY` name is no longer read; store the existing token under `POSTHOG_STAGING_API_KEY` in staging SSM and dev/staging campaign secrets before deploying. `pnpm secrets:push <env>` validates project selection before writing.
4. Apply `iac/launch-campaign` for each deployed environment so the API Lambda has `CAMPAIGN_ENV`. This must precede the new facts-forwarder code. Roll `zkmoney-api` to load changed SSM values and recycle campaign Lambdas after secret changes. The wallet proxy refreshes its SSM bundle within five minutes.
5. Run the checks below, seed dashboards, and deploy staging builds. Verify ordinary events, campaign pings, reports, campaign facts, and the delayed paylink export. Observe production events after release and verify they do not appear in staging. Compare the actual stored/forwarded events, not just HTTP status codes. Verify reports through authenticated cloud-console reads, and confirm that PostHog receives no new `error_reported` events after the [forwarding cutover](../cloud-console-cutover.md).

```sh
# Read-only: compares both analytics databases, ingest keys, proxy routes, and PostHog destinations.
# Also checks campaign dev/staging/prod facts forwarding against the wallet destinations.
pnpm metrics:check
pnpm metrics:check --require-forwarding
```

The command uses AWS profiles `zkmoney-dev`, `zkmoney-staging`, and `zkmoney-prod`. Wallet SSM reads use `AWS_REGION` (default `eu-west-2`). Campaign reads use `us-east-1` for staging/production and `eu-west-2` for dev; `METRICS_CAMPAIGN_AWS_REGION` overrides the campaign region. Override individual profiles with `METRICS_AWS_PROFILE_DEV`, `METRICS_AWS_PROFILE_STAGING`, and `METRICS_AWS_PROFILE_PROD`. It reads SSM, Secrets Manager, and Lambda configuration without printing secret values. Campaign database checks use the Lambda's selected RDS Proxy destination when enabled, otherwise `DATABASE_URL`. `--require-forwarding` requires both wallet and campaign forwarding in staging and production; intentionally disabled dev forwarding is allowed. A successful check compares configured tokens and project IDs; it does not authenticate those tokens against PostHog. Confirm ingestion in the intended projects during the smoke check.

The existing `validate-secrets.sh` deployment gate also validates each tier's usage proxy, ingest-key mirror, and PostHog configuration. During initial provisioning it defers a missing database URL and an absent optional `web-wallet/PROXY_ROUTES` value. A configured proxy must still pass all route and key checks. The cross-environment command above requires configured database destinations and wallet proxies.

The hosted facts schedule targets `launch-campaign-facts-<env>` with `{"lcwTask":"lcw.facts-forward","argv":[]}` hourly after activation; dev uses the API task. Before enabling a new schedule, inventory both EventBridge Scheduler schedules and legacy EventBridge rules/targets in its account and retire or import an existing facts trigger so only one remains. A successful dry run lists eligible facts without sending or moving cursors. The paylink export runs hourly in the API and retains its approximately 24-hour delay.

## Historical campaign events

The launch campaign and its preview hosts are retired. The queries below inspect retained campaign events; there is no campaign preview deployment or browser delivery check to run.

Query staging analytics Postgres with read-only access. Set `start` and `end` to the UTC window to inspect in psql. Reports are stored separately in `error_reports` and are not exported to PostHog.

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

Query the configured staging PostHog project with the same UTC window to inspect the exported rows.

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

## Dashboards

Use the same checked-in dashboard specification in both projects. The environment argument is mandatory, including dry runs. The CLI prints the environment, API host, and project ID before making requests.

```sh
cd packages/backend/zkmoney-api
pnpm posthog:seed --env staging --dry
pnpm posthog:seed --env staging
pnpm posthog:seed --env production --dry
pnpm posthog:seed --env production
```

A plain seed renames a seeded dashboard or insight in place when the spec lists its old name under `formerNames`, so its ID, links and dashboard placements stay. It renames only an object that carries the seed tag, and only when no object already has the new name. An old-name object next to a new-name one is printed as `conflict` and left for you to delete, even with `--prune`. Several old-name candidates for one spec object stop the run before any write. `--dry` prints the same renames without writing. A panel replaced by a different measure lists no former name: the seed prints the old one as `orphan` and leaves it published until `--prune` soft-deletes it.

To rebuild a project's dashboards from scratch, add `--reset`. It soft-deletes every dashboard in the project, including dashboards the seeder did not create, and every insight that carries the seed tag or a spec insight name, then seeds again. Other insights are kept but lose their dashboard placement. Dashboard IDs change, so saved bookmarks stop working. The CLI reads both lists, prints what it will delete and asks you to type the environment name before it writes anything. It reads both lists again before the first delete, deletes only the listed objects (so `--prune` has no effect), prints each delete as it lands, and matches anything created since the plan by name instead of duplicating it. It refuses to run without an interactive terminal. `--dry --reset` prints the plan without asking.

The tier deploy (`.github/workflows/deploy-new-version.yml`, job `seed-dashboards`) runs the plain seed for staging and production after the services roll, so a merged panel goes live with the next deploy. It never prunes or resets, and its failure never holds a deploy. Each GitHub environment needs a `POSTHOG_SEED_API_KEY` secret and a `POSTHOG_PROJECT_ID` variable; without them the job skips with a notice. Because every deploy re-seeds, an edit made in the PostHog UI to a seeded panel lasts only until the next deploy: change `seedSpec.ts` instead. Events are never touched, and unseeded dashboards are left alone.

For a manual run, provide `POSTHOG_PERSONAL_API_KEY` with dashboard/insight read and write permissions restricted to the intended projects. Environment-specific `POSTHOG_STAGING_PERSONAL_API_KEY` and `POSTHOG_PRODUCTION_PERSONAL_API_KEY` override it. The private API uses `POSTHOG_API_HOST` (`https://us.posthog.com` by default), or `POSTHOG_STAGING_API_HOST` / `POSTHOG_PRODUCTION_API_HOST`. Match the projects' regions. Personal keys are operator credentials and do not belong in the application secrets; the deploy's key lives only in its GitHub environment, ideally a service account's key scoped to one project.

## Wallet geography rollout

Consented wallet events carry a country and region only when three parts are live: the API that reads `x-viewer-geo` (zkmoney-api), the API edge that forwards it (the `zkmoney_api_cloudfront` forward list in `iac/modules/app-tier`), and the `/svc` proxy Lambda that sets it. The proxy sends the header on every usage event, including the campaign, landing-page and signup events the API keeps no geography for, and the API edge's WAF logs every request. The WAF must therefore redact `x-viewer-geo` (`redacted_headers` of `waf_cloudfront` in `iac/modules/app-tier/waf.tf`) before the proxy starts sending it:

1. Apply the app-tier Terraform for the tier. This adds the WAF log redaction and the API edge forward list.
2. Roll zkmoney-api.
3. Publish the wallet. The publish script rolls the proxy Lambda code.
4. Run the acceptance checks below on staging, then seed the dashboards ([Dashboards](#dashboards)).

To roll back, restore the previous proxy code first; remove the redaction only after the proxy has stopped sending the header.

Acceptance on staging, with a probe session id that can be excluded later:

- A consented wallet event stores `geo_country` and, where CloudFront has one, `geo_region` in the row's payload, and its PostHog event has the same two values and no `$geoip_*` properties.
- With consent off, and with `?demo`, nothing is sent.
- A campaign ping, a paylink-web landing beacon, a signup passkey result, a hand-off diagnostic, a paylink lifecycle event and an error report store no `geo_*` keys.
- The API edge's WAF log entries for those requests show `x-viewer-geo` as redacted.
- Forged headers: send a wallet event with `CloudFront-Viewer-Country: FR`, `CloudFront-Viewer-Country-Region: IDF` and `x-viewer-geo: FR-IDF` from a client outside France and outside AWS. The row must show the client's real country and region. Repeat from a client inside the AWS network, such as an EC2 instance, for which CloudFront adds no region. The row must show the real country and either no region or the real one. If a forged region is stored, change the proxy to send the country only before releasing to production.

These checks need hosted requests; the repository tests cover the proxy and the API with fixed CloudFront headers only.

## Pause forwarding

Unset the selected environment’s capture token to stop PostHog exports while retaining Postgres ingestion. Preserve database contents, peppers, and cursors. Restoring the token resumes normal forwarding. Error reports are not exported with or without the token.
