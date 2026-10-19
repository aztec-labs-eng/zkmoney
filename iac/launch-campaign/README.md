# iac/launch-campaign

Terraform for the launch campaign (`packages/launch-campaign-web`): the sign-up site, invite links, the campaign API and its database. One root for dev, staging and prod, each in its own AWS account and state. Day-to-day tasks and bring-up are in the [campaign runbook](../docs/launch-campaign.md).

## At a glance

| | dev | staging | prod |
| --- | --- | --- | --- |
| Account | `537528034684` | `482881544723` | `478111025638` |
| Region | `eu-west-2` | `us-east-1` | `us-east-1` |
| Site | `launch.dev.zk.money` | `launch.staging.zk.money` | `launch.zk.money` |
| Invite links | `invite.dev.zk.money` | `invite.staging.zk.money` | `invite.zk.money` |
| API | `api.launch.dev.zk.money` | `api.launch.staging.zk.money` | `api.launch.zk.money` |
| OG images | `cdn.launch.dev.zk.money` | `cdn.launch.staging.zk.money` | `cdn.launch.zk.money` |
| PR previews | none | `pr-<n>.launch.staging.zk.money` | none |
| Database | RDS `db.t3.micro`, direct | RDS `db.t3.micro`, via RDS Proxy | RDS `db.m7g.xlarge` Multi-AZ, via RDS Proxy |
| Facts forwarder | no | hourly | hourly |
| Alarm notifications | no | no | `obsidion-prod-alerts-us-east-1` |
| State | `zkmoney-tfstate-dev` | `obsidion-tfstate-staging` | `obsidion-tfstate-prod` |

State key: `iac/envs/<env>/launch-campaign/terraform.tfstate`. All state buckets are in `eu-west-2`. A wrong `-var environment` for your credentials fails before planning (account check in `main.tf`).

## How a request flows

```mermaid
flowchart LR
  v["Visitor"] --> site["CloudFront site<br/>launch.zone"]
  v --> inv["CloudFront invite<br/>invite.zone"]
  v --> og["CloudFront OG CDN<br/>cdn.launch.zone"]
  site -->|"static"| fb[("S3 front-end bucket")]
  site -->|"/api/*, /invite/*<br/>stamped"| gw["API Gateway<br/>api.launch.zone"]
  inv -->|"/code, /@tag<br/>stamped"| gw
  og --> ogb[("S3 OG bucket")]
  gw --> auth["Authorizer Lambda<br/>checks origin stamp"]
  gw --> api["API Lambda<br/>in VPC"]
  api --> proxy["RDS Proxy"]
  proxy --> db[("RDS Postgres")]
  api --> q["SQS push queue"]
  q --> worker["Push worker Lambda"]
  api -->|"name checks, via NAT"| acct["account.zone"]
  sched["EventBridge Scheduler"] -->|"every 5 min"| api
  sched -->|"hourly"| facts["Facts Lambda"]
  facts --> proxy
```

- A WAF (`launch-campaign-<env>-cloudfront`) sits in front of the site, invite and preview distributions: managed rules, rate limits of 2000 per 5 min on `/api/` and `/invite/` and 100 per 5 min on `/api/registration/available`, and geo blocking on prod.
- The viewer-request function stamps every API-bound request with the KeyValueStore's `origin-secret` (`x-campaign-origin-verify`), writes `x-campaign-viewer-ip` and `x-forwarded-host`, and strips client-supplied forwarding headers. API Gateway's authorizer rejects unstamped requests, so the API cannot be called directly.
- The browser stays on one origin; no CORS is involved.

## What it creates

| Area | Resources |
| --- | --- |
| API | `launch-campaign-api-<env>` Lambda (Node 22, in the VPC), HTTP API with a `$default` route, authorizer Lambda `launch-campaign-authorizer-<env>` (outside the VPC, results cached 300 s), KMS key `alias/launch-campaign-api-<env>`, secret `launch-campaign-api-<env>` |
| Database | VPC `10.84.0.0/16` with one NAT, Postgres 17 `launch-campaign-<env>` (db `launch_campaign`, master `campaign_admin`), RDS Proxy on staging and prod, bastion `launch-campaign-bastion-<env>` |
| Workers | SQS `zkmoney-launch-campaign-push-<env>` with a DLQ and the push worker Lambda; facts Lambda `launch-campaign-facts-<env>` (staging, prod) with a failure queue; reminder sweep every 5 minutes |
| Front end | Bucket `zkmoney-launch-campaign-frontend-<env>-<region>` (versioned, `previews/` expire after 14 days), site and invite distributions, staging preview distribution, KeyValueStore `launch-campaign-frontend-<env>-auth` |
| OG images | Bucket `zkmoney-launch-campaign-og-<env>-<region>` (`og/*` public-read) and its CDN |
| DNS | Certificates, CAA records and aliases for every host in the account root's zone |
| IAM | Preview publish role `launch-campaign-ci-deploy-<env>` (dev, staging); PR plan role `launch-campaign-ci-plan-staging`; users `launch-campaign-og-writer-<env>` and `launch-campaign-push-<env>` for writers outside AWS; on dev, the account's GitHub OIDC provider |
| Monitoring | Alarms and dashboard `launch-campaign-<env>-operations` (staging, prod) |
| Facts | SSM `/launch-campaign/<env>/facts/frontend/*` for the publisher |

Pass `-var <name>=""` to opt a hostname out: `site_domain`, `invite_domain` (needs `site_domain`), `api_domain`, `cdn_domain`.

## Apply

CI applies this root on every relevant merge to `next` (staging) and in every `Deploy Launch Campaign (AWS)` run, including prod from the release tag. Apply by hand only for bring-up or break-glass.

> [!WARNING]
> Build all three Lambda zips first. Terraform hashes them at plan time, and creating or replacing a function ships whatever zip is on disk. An apply never updates the code of an existing function (`ignore_changes`), so code changes go out with `pnpm deploy:backend <env>`.

```sh
(cd packages/launch-campaign-web && pnpm build:api-lambda && pnpm build:push-lambda && pnpm build:facts-lambda)
iac/scripts/tf.sh <env> launch-campaign init     # once per environment
iac/scripts/tf.sh <env> launch-campaign plan
iac/scripts/tf.sh <env> launch-campaign apply
```

Dev infra applies from CI only after `DEV_CAMPAIGN_CUTOVER_COMPLETE=true` is set in the `launch-campaign-dev` GitHub environment.

## The API secret

The API Lambda reads one JSON document from Secrets Manager (`launch-campaign-api-<env>`) at cold start. Terraform-set function variables win over same-named keys.

| Key | Purpose |
| --- | --- |
| `DATABASE_URL` | Direct database URL, used when not on RDS Proxy and for rollback |
| `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` | Session auth. `BETTER_AUTH_URL` is the canonical site origin |
| `TRUSTED_ORIGINS` | Exact origins allowed to make state-changing calls (staging adds `https://*.launch.staging.zk.money`) |
| `X_CLIENT_ID`, `X_CLIENT_SECRET` | Sign in with X |
| `INVITE_LINK_BASE_URL`, `INVITE_COOKIE_DOMAIN` | Invite links |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Web push |
| `CAMPAIGN_ORIGIN_SECRET`, `CAMPAIGN_ORIGIN_SECRET_PREVIOUS` | The edge stamp, and the old one during rotation |
| `CAMPAIGN_PREVIEW_ORIGIN_SECRET` | Prod only: stamp for prod-backed previews |

Fill it with `pnpm secrets:push <env>` from `packages/launch-campaign-web` (reads `.env.secrets.<env>`). The full key list is in `packages/launch-campaign-web/.env.example`. The facts key is separate, in SSM `/obsidion/<env>/launch-campaign-facts/FACTS_UUID_KEY` (`eu-west-2`).

## Edge keys

The front-end KeyValueStore (`frontend_auth_kvs_arn` output, in `us-east-1`) holds two keys. Neither enters Terraform state.

| Key | Effect when present | When absent |
| --- | --- | --- |
| `basic-auth` | Site, previews and invite pages ask for credentials (OG images stay public) | Public |
| `origin-secret` | Stamps API requests; must equal `CAMPAIGN_ORIGIN_SECRET` | `/api/*` and `/invite/*` return 503 |

A function that cannot read the store returns 503. Commands to set, rotate and remove them are in the [runbook](../docs/launch-campaign.md#edge-keys).

## Database and RDS Proxy

Lambdas connect through RDS Proxy with IAM tokens on staging and prod (`rds_proxy_enabled` and `database_connection_mode` default from the environment). Dev connects directly. Operators connect through the bastion with SSM; it has no ingress and no SSH.

Moving an environment onto the proxy takes several applies, because the proxy's credential secret must be filled between them:

1. Apply with `-var rds_proxy_enabled=false -var database_connection_mode=direct`. This creates the empty proxy secret.
2. Run `pnpm exec tsx scripts/setup-database.ts <env>` over the tunnel. It creates `campaign_app` if missing and fills the proxy secret.
3. Apply with `-var rds_proxy_enabled=true -var database_connection_mode=direct`. Wait for the proxy target to be `AVAILABLE`, then smoke-test.
4. Apply with no overrides (`rds-proxy-iam`). Smoke-test again.

Migrations run through the API Lambda (`pnpm db:migrate:aws <env>`), so they never need a tunnel.

## Previews

Staging only. `pr-<n>.launch.staging.zk.money` serves `previews/pr-<n>/` from the site bucket, with `/api/*` and `/invite/*` going to the staging API. The build runs without credentials; the publish uses the narrow `launch-campaign-ci-deploy-staging` role through `AWS_PREVIEW_ROLE_ARN`, whose delete rights cover only `previews/*`. Prod-backed campaign previews (`launch-pr-<n>.preview.zk.money`) are hosted by the app tier: see [Web wallet hosting](../docs/web-wallet-hosting.md#prod-backed-preview-host).

## Writers outside AWS

The deployed API and workers use their Lambda roles. For a writer running elsewhere, create an access key out of band (keys never go in Terraform state):

```sh
aws iam create-access-key --user-name launch-campaign-og-writer-<env>   # OG bucket
aws iam create-access-key --user-name launch-campaign-push-<env>        # push queue
```

| Variable | From |
| --- | --- |
| `OG_IMAGE_BUCKET`, `OG_IMAGE_S3_REGION` | `bucket_name`, `bucket_region` outputs |
| `OG_IMAGE_PUBLIC_BASE_URL` | `cdn_url` output |
| `PUSH_SQS_QUEUE_URL`, `PUSH_SQS_REGION` | `push_queue_url`, `bucket_region` outputs |

## Vercel

Vercel still hosts the desktop download page (`ci-vercel-pages.yml`). `web_domain` creates a Vercel CNAME only when set; it exists to roll back a hostname cutover ([dev campaign cutover](../../docs/deploy-dev-campaign.md)).

To move a hostname from a Vercel CNAME to CloudFront: the hostname's own certificate cannot issue while the CNAME exists (CAA follows it to Vercel's CAs), so first add it as a CloudFront alias on a validated wildcard certificate, then remove the CNAME, then switch `site_domain`:

```sh
CERT=$(aws acm list-certificates --region us-east-1 \
  --query "CertificateSummaryList[?DomainName=='*.<zone>'].CertificateArn" --output text)
iac/scripts/tf.sh <env> launch-campaign apply -var site_certificate_arn="$CERT" -var 'site_aliases=["launch.<zone>"]'
iac/scripts/tf.sh <env> launch-campaign apply -var site_certificate_arn="$CERT" -var 'site_aliases=["launch.<zone>"]' -var web_domain=""
iac/scripts/tf.sh <env> launch-campaign apply -var site_certificate_arn="$CERT" -var site_domain=launch.<zone> -var web_domain=""
```

Then make the values the environment's defaults so the overrides disappear.
