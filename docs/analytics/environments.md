# Metrics environments

Hosted wallet and campaign metrics have two destinations: staging for development, previews, and staging deployments; production for released products. Wallet, campaign, and paylink-page metrics share one PostHog project within each destination. The selected blockchain network and Vite's production build mode do not determine the metrics environment.

The original pre-release database was identified as staging in ULT-829. Verify provenance separately for restored or mixed historical databases; a NULL report environment is not evidence of staging or production. Production uses separate databases and a separate PostHog project. Environment separation is based on deployment configuration; event timestamps do not select an environment.

## Routing

| Producer | Staging destination | Production destination |
| --- | --- | --- |
| Hosted wallet, including error reports and paylink lifecycle events | Same-origin `/svc/usage`, through the staging proxy to staging `zkmoney-api` and its Postgres database | Same-origin `/svc/usage`, through the production proxy to production `zkmoney-api` and its Postgres database |
| Campaign browser pings and reports | `https://wallet.staging.zk.money/svc/usage` | `https://wallet.zk.money/svc/usage` |
| Paylink landing beacon | Every host except `paylink.zk.money` uses the staging wallet proxy | `paylink.zk.money` uses the production wallet proxy |
| Campaign facts | Dev and staging campaign databases forward to staging PostHog when enabled | The production campaign database forwards facts to production PostHog |

While the staging wallet’s basic-auth gate is enabled, campaign pings and paylink landing beacons cannot reach its hosted proxy. Disarm that gate for their end-to-end rollout verification. Authenticated same-origin hosted wallet requests continue to work with the gate enabled.

Campaign databases remain operational databases for their respective deployments. This change does not combine their users, invitations, or credentials. Error reports stay in the appropriate analytics Postgres database and are read through the authenticated cloud-console. They produce no PostHog export, even when the environment's capture key is configured. See [Error reports](./dashboards.md#error-reports-ult-827) for cutover, source health, dormant schema and exact report panel retirement. Phase 5 (ULT-927) adds the cloud-console runbook at `docs/cloud-console.md` to record environment readiness and rollout evidence. Wallet consent, demo suppression, separate report identifiers, analytics event/property allowlists, paylink peppers and the delayed/coarsened paylink export still apply.

## Configuration

The API derives its report environment and analytics destination from the neutral `src/environment.ts` module: `OBSIDION_TIER=prod` selects production; `dev` and `staging` select staging. Campaign Lambda functions receive `CAMPAIGN_ENV` from Terraform, with the same mapping. Local runs default to staging; unknown tiers are rejected. Lambda facts forwarding refuses to run without its tier.

| Variable | Use |
| --- | --- |
| `POSTHOG_STAGING_API_KEY` | Capture token for dev and staging deployments. Unset disables staging usage/paylink forwarding. |
| `POSTHOG_PRODUCTION_API_KEY` | Capture token for production deployments. Unset disables production usage/paylink forwarding. |
| `POSTHOG_HOST` | Capture host for this deployment, normally `https://us.i.posthog.com` or `https://eu.i.posthog.com`. Defaults to US. |
| `POSTHOG_STAGING_HOST`, `POSTHOG_PRODUCTION_HOST` | Optional environment-specific overrides of the capture host. |
| `POSTHOG_STAGING_PROJECT_ID` | Staging project ID for verification and dashboard seeding. |
| `POSTHOG_PRODUCTION_PROJECT_ID` | New production project ID for verification and dashboard seeding. |
| `VITE_METRICS_ENVIRONMENT` | `staging` or `production`, selected explicitly by hosted wallet deployment tooling. Campaign builds default to staging. |
| `VITE_ZKMONEY_API_URL` | Wallet analytics endpoint; absent keeps wallet analytics disabled. Hosted wallets use `/svc/usage`. Builds with an explicit metrics environment require absolute overrides to use that tier's wallet proxy, or a localhost proxy for development. The reserved `http://analytics.e2e.invalid` endpoint is accepted only for staging wallet tests and cannot be published. |

Store API values under `/obsidion/<staging|prod>/zkmoney-api/` in SSM. Store campaign values in the corresponding `launch-campaign-api-<dev|staging|prod>` Secrets Manager document. Within an environment, both services must use the same capture token and host. Tokens stay server-side. The project IDs are not credentials.

Both PostHog senders stamp `metrics_environment` from deployment configuration. Client properties cannot override it. Forwarding uses the selected environment’s records and normal cursors, without a release-date filter. Campaign `--reset` replays that environment’s facts. Paylink exports keep their privacy delay and day-truncated timestamps.

For wallet builds with an explicit `VITE_METRICS_ENVIRONMENT`, the Vite plugin validates the resolved environment, including dotenv overrides, and emits `metrics-target.json`. Wallet builds without that setting retain their configured analytics URL and emit no metrics metadata; they cannot pass hosted publish checks. This preserves the existing desktop build configuration. Campaign builds always apply the checks. Publish commands check this file before uploading a bundle, including cached PR artifacts. A staging bundle cannot be published as production, and a production bundle cannot be published as a preview. Local development rejects a production metrics target. The campaign also requires `VITE_CAMPAIGN_ENV=prod` for a production metrics build.

## Deployment and verification

1. Use the existing PostHog project for staging and a separate project for production. Record both project IDs.
2. Configure separate staging and production databases and ingest keys. Keep current wallet analytics and campaign data in staging; use empty production databases for launch.
3. Set `POSTHOG_STAGING_API_KEY` and `POSTHOG_STAGING_PROJECT_ID` to the existing staging project’s values, and `POSTHOG_PRODUCTION_API_KEY` and `POSTHOG_PRODUCTION_PROJECT_ID` to the production project’s values. Seed the API values with `iac/scripts/seed-secrets.sh <staging|prod>` and set matching values in each campaign secret. Dev/staging campaign forwarding uses the staging token when enabled. The former `POSTHOG_API_KEY` name is no longer read; store the existing token under `POSTHOG_STAGING_API_KEY` in staging SSM and dev/staging campaign secrets before deploying. `pnpm secrets:push <env>` validates project selection before writing.
4. Apply `iac/launch-campaign` for each deployed environment so the API Lambda has `CAMPAIGN_ENV`. This must precede the new facts-forwarder code. Roll `zkmoney-api` to load changed SSM values and recycle campaign Lambdas after secret changes. The wallet proxy refreshes its SSM bundle within five minutes.
5. Run the checks below, seed dashboards, and deploy staging builds. Verify ordinary events, campaign pings, reports, campaign facts, and the delayed paylink export. Observe production events after release and verify they do not appear in staging. Compare the actual stored/forwarded events, not just HTTP status codes. Verify reports through authenticated cloud-console reads, with zero report exports; follow its per-environment readiness gate before deploying the ingest removal.

```sh
# Read-only: compares both analytics databases, ingest keys, proxy routes, and PostHog destinations.
# Also checks campaign dev/staging/prod facts forwarding against the wallet destinations.
pnpm metrics:check
pnpm metrics:check --require-forwarding
```

The command uses AWS profiles `zkmoney-dev`, `zkmoney-staging`, and `zkmoney-prod`. Wallet SSM reads use `AWS_REGION` (default `eu-west-2`). Campaign reads use `us-east-1` for staging/production and `eu-west-2` for dev; `METRICS_CAMPAIGN_AWS_REGION` overrides the campaign region. Override individual profiles with `METRICS_AWS_PROFILE_DEV`, `METRICS_AWS_PROFILE_STAGING`, and `METRICS_AWS_PROFILE_PROD`. It reads SSM, Secrets Manager, and Lambda configuration without printing secret values. Campaign database checks use the Lambda's selected RDS Proxy destination when enabled, otherwise `DATABASE_URL`. `--require-forwarding` requires both wallet and campaign forwarding in staging and production; intentionally disabled dev forwarding is allowed. A successful check compares configured tokens and project IDs; it does not authenticate those tokens against PostHog. Confirm ingestion in the intended projects during the smoke check.

The existing `validate-secrets.sh` deployment gate also validates each tier's usage proxy, ingest-key mirror, and PostHog configuration. During initial provisioning it defers a missing database URL and an absent optional `web-wallet/PROXY_ROUTES` value. A configured proxy must still pass all route and key checks. The cross-environment command above requires configured database destinations and wallet proxies.

Verify any EventBridge facts-forwarding schedules invoke their own `launch-campaign-api-<env>` with `{"lcwTask":"lcw.facts-forward","argv":[]}`. A successful dry run lists eligible facts without sending or moving cursors. The paylink export runs hourly in the API and retains its approximately 24-hour delay.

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

## Pause usage and paylink forwarding

Unset the selected environment’s capture token to stop usage and paylink PostHog exports while retaining Postgres ingestion. Preserve database contents, peppers, and cursors. Restoring the token resumes those exports. Error reports have no export worker and do not depend on this token. Do not remove a shared capture key as part of the report cutover.
