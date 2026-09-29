# iac/launch-campaign

Per-environment AWS resources for the launch campaign (see `packages/launch-campaign-web`): the campaign API (Lambda + API Gateway HTTP API + KMS key + Secrets Manager secret), the S3 bucket + writer IAM user for invite-link OG card images, the SQS queue (+ DLQ + IAM user) that fans out web push notification broadcasts, and the S3 + CloudFront hosts for the static front end and staging-backed PR previews (`frontend.tf`, `invite.tf`; see "The AWS front end" below), plus the prod apex landing (`apex.tf`). Vercel remains only for the dev hostname until its separate AWS slot is added.

One root, three environments (`dev`, `staging`, `prod`), each in its **own AWS account** with its own state. The account interlock in `main.tf` refuses a mismatched `-var environment` before anything is planned. Staging and prod run every regional resource in `us-east-1` (`aws_region`, validated to a US region): their database holds user emails and IPs, which must reside in the US. Dev stays in `eu-west-2`; its data lives in Neon. Terraform state buckets stay in `eu-west-2`.

For the end-to-end staging sequence (init through deploy and smoke test), see [launch-campaign-staging-deploy-runbook.md](../docs/launch-campaign-staging-deploy-runbook.md).

## Apply

Build the Lambda bundles first (local artifacts, not committed). The functions
`ignore_changes` on `filename` and `source_code_hash`, so an apply against an existing function
never touches its code — but a **create** ships whatever ZIP is on disk, and that covers a
replacement as much as a greenfield apply (`function_name` and `package_type` force one, as does
`-replace`), where CI's placeholders are empty files. Never apply without building:

```shell
cd packages/launch-campaign-web
pnpm build:api-lambda    # dist-lambda/api-lambda.zip  -> api.tf + authorizer.tf
pnpm build:push-lambda   # dist-lambda/push-lambda.zip -> lambda.tf
pnpm build:facts-lambda  # dist-lambda/facts-lambda.zip -> facts.tf (hosted tiers)
```

Staging also applies on a push to `next` (`deploy-launch-campaign-infra.yml`), under the tier's shared `github-actions-admin-staging` — the same identity every other canonical deploy uses, trusted on this root's own `launch-campaign-staging` environment as well as `staging` (`iac/accounts/staging`). Prod stays operator-applied.

Before the first facts-worker apply in either hosted account, inventory EventBridge Scheduler schedules and legacy EventBridge rules/targets for an existing `lcw.facts-forward` payload. Import an exact existing schedule or retire the old trigger so the new schedule cannot run beside it. No Terraform apply or schedule activation is part of local bundle validation.

Then run via the per-env wrapper (`iac/scripts/tf.sh`): it keeps each environment's local terraform data in its own `TF_DATA_DIR` (`.terraform-<env>`, gitignored) so all environments stay initialized side by side, injects that environment's backend bucket/key on `init`, appends `-var environment=<env>`, and defaults `AWS_PROFILE` to `zkmoney-<env>`:

```shell
./iac/scripts/tf.sh <env> launch-campaign init   # once per environment
./iac/scripts/tf.sh <env> launch-campaign apply
```

(Raw `terraform` still works with the `-backend-config` flags in `main.tf`'s header, at the cost of re-running `init` on every environment switch.)

The API's custom domain (the origin the Vercel rewrite targets) is driven by `api_domain`. Dev and staging need no flags: the domain defaults to `api.launch.<env>.zk.money`, and its certificate, validation records and alias record are created in the zone the account root owns (`iac/accounts/<env>`, looked up by name — apply that root first; `-var api_domain=""` opts out, leaving just the execute-api endpoint). Prod's zone is the `zk.money` apex (`iac/accounts/prod`) and is wired the same way, its default dropping the environment segment: `api.launch.zk.money`. With a custom domain, execute-api is disabled and `api_endpoint` is null. Without one, execute-api remains CloudFront's stamped origin. Run smoke tests through the site URL; all API origins require the edge stamp. Redeploying API code is `pnpm deploy:backend <env>`, not an apply: the function ignores `filename` and `source_code_hash`, so a rebuilt zip reaches it only through `update-function-code`.

Switching environments is just running the wrapper with the other environment name; no re-init needed once each has been initialized.

## What it creates

- A shared CloudFront WAF ACL for the site, preview, invite and apex hosts: count mode by default, scoped rate limiting and 30-day redacted logs. Sampling is disabled; the OG CDN is excluded.
- `launch-campaign-authorizer-<env>` Lambda (`authorizer.tf`): a 128 MB / 5 s origin-stamp checker from the API ZIP, outside the VPC. API Gateway requires a valid stamp before invoking the API; the app checks again before DB-backed rate limiting. Two stamps: `CAMPAIGN_ORIGIN_SECRET` (the canonical edges, any host) and, on prod, `CAMPAIGN_PREVIEW_ORIGIN_SECRET`, accepted only when `x-forwarded-host` is `launch-pr-<n>.preview.zk.money` — the prod-backed PR previews the staging account hosts (`iac/zkmoney-app`). The gateway keys its 300 s result cache on both headers, so every stamping edge must send `x-forwarded-host` (the CloudFront functions write it; Vercel adds it on proxied rewrites).
- `launch-campaign-api-<env>` Lambda (`api.tf`): the whole campaign backend (`src/api/lambda.ts`, Node 22) behind an API Gateway HTTP API with payload v2 and a `$default` route/stage, access-logged to CloudWatch. Its role is least-privilege: its own log group, `kms:Encrypt`/`kms:Decrypt` on the campaign key, `GetSecretValue` on the campaign secret, OG-bucket read/write, and async self-invocation (off-request OG card generation). Plus the `alias/launch-campaign-api-<env>` KMS CMK (rotation enabled; encrypts the X OAuth tokens at rest) and the `launch-campaign-api-<env>` Secrets Manager secret.
- `zkmoney-launch-campaign-og-<env>-<region>` bucket, BucketOwnerEnforced, ACLs blocked. Objects under `og/*` are public-read via bucket policy: link previews (Slack, iMessage, X) fetch `og:image` unauthenticated.
- A CloudFront distribution in front of the bucket (`cdn.tf`; `cdn.launch.<env>.zk.money`, prod `cdn.launch.zk.money`) reading via Origin Access Control, with the same variable scheme as the API domain: every environment defaults on, its us-east-1 certificate and alias records created in the account root's zone, `-var cdn_domain=""` opts out. Set `OG_IMAGE_PUBLIC_BASE_URL` to the `cdn_url` output so served card URLs go through it; direct S3 read keeps working either way.
- The campaign's DNS (`dns.tf`): API, CDN, canonical site, invite, and staging preview-wildcard certificates with their validation records and aliases. The legacy `web_domain` / `web_vercel_target` record remains for dev until its cutover.
- `launch-campaign-og-writer-<env>` IAM user with `GetObject`/`PutObject` on `og/*` and `ListBucket` (so a missing-key `HeadObject` answers 404, which the app's exists-check requires). The deployed API writes with its Lambda role instead; the user is for writers outside AWS.
- `zkmoney-launch-campaign-push-<env>` SQS queue (long polling, 60s visibility timeout) with a DLQ redrive after 5 receives, plus the `launch-campaign-push-<env>` IAM user (send + receive + delete) for out-of-AWS senders that need static credentials; the broadcast CLI and dev drain otherwise use the ambient credential chain.
- `launch-campaign-ci-deploy-<env>` IAM role (dev/staging only; `oidc.tf`): GitHub Actions assumes it via OIDC for code-only deploys of the API, worker and authorizer plus front-end publishing; staging additionally has write/delete access under `frontend/previews/*`. It is now the PR-preview path's role only — `deploy-launch-campaign-preview.yml` and `cleanup-preview-app.yml`, which publish unreviewed pull-request bundles, so the `previews/*`-scoped delete is load-bearing; they read it from the `launch-campaign-staging` environment's `AWS_PREVIEW_ROLE_ARN`. The canonical deploys read that environment's `AWS_DEPLOY_ROLE_ARN`, which points at the tier admin role. The dev role exists but no CI job uses it since the auto dev-tier label path was retired. Point the `AWS_LAUNCH_CAMPAIGN_DEPLOY_ROLE_STAGING` repo secret and the `launch-campaign-staging` environment's `AWS_DEPLOY_ROLE_ARN` variable at staging's `ci_deploy_role_arn` output. Code deploys and applies no longer race: those functions `ignore_changes` on their zip attrs, so an apply against an existing environment leaves CI's code in place.
- `launch-campaign-ci-plan-staging` IAM role (staging only; `plan-role.tf`): the read-only identity `ci-infra.yml`'s `plan-staging-campaign` job assumes on a pull request to `terraform plan` this root, trusted on subject `repo:<repo>:pull_request`. Enumerated reads plus the root's own state key; `secretsmanager:GetSecretValue` is deliberately absent, since an unmerged pull request can assume it. Point the `AWS_LAUNCH_CAMPAIGN_PLAN_ROLE_STAGING` repo secret at the `ci_plan_role_arn` output. No apply job exists — applies stay operator-run.
- `zkmoney-launch-campaign-frontend-<env>-<region>` bucket + `launch-campaign-frontend-<env>` CloudFront distribution (`frontend.tf`): the canonical host for the Vite bundle, private bucket behind Origin Access Control, `/api/*` and `/invite/*` proxied to the API on the same origin. Staging also creates one shared wildcard preview distribution for `pr-<number>.launch.staging.zk.money`; its viewer-request function maps each host to `previews/pr-<number>/` in the same bucket while keeping API traffic on staging. Both distributions share the basic-auth/origin-stamp KeyValueStore. Hostnames: prod `launch.zk.money`, staging `launch.staging.zk.money`, dev `launch-aws.dev.zk.money` until its cutover.
- `launch-campaign-frontend-<env>` invite distribution (`invite.tf`; `invite_domain`, staging `invite.staging.zk.money`, prod `invite.zk.money`, dev `invite-aws.dev.zk.money`): the bare-domain invite flavor, API as its only origin, the same function in `invite` mode applying the site's KeyValueStore basic-auth curtain and turning `<host>/<code>` into the stamped `/invite/<code>` and `<host>/@<tag>` into `/invite/@<tag>`, while redirecting other paths to the gated site. Only the configured invite Host is accepted (case-insensitively); raw CloudFront and explicit-port Host values return 403. Shares the site certificate as a SAN.
- The apex landing distribution (`apex.tf`; `apex_domains`, prod `zk.money` and `www.zk.money`, none elsewhere): a viewer-request function answers every request, so the distribution never contacts its origin. It uses its own us-east-1 certificate unless `apex_certificate_arn` names an existing one. See "The apex landing" below.
- `launch-campaign-push-worker-<env>` Lambda + SQS event source mapping: the serverless queue consumer (batch size 10, `ReportBatchItemFailures`, max concurrency 5). Its secret contains `DATABASE_URL` and VAPID values; Terraform sets the database connection mode and proxy details.
- `launch-campaign-facts-<env>` Lambda (`facts.tf`, staging/prod only): a five-minute Node 22 worker for the existing Postgres facts transaction. It reads the selected PostHog capture key, optional project ID, and tier-specific host override (falling back to the shared host) from the tier's zkmoney-api SSM tree, plus the facts UUID key from its own SSM parameter in `eu-west-2` on each invocation. Terraform supplies RDS Proxy IAM configuration; direct-mode rollback reads only `DATABASE_URL` from the API secret. Dev continues to use the API task. After creation, the normal backend publisher updates and waits for the facts ZIP; Terraform ignores subsequent ZIP changes.
- One hourly EventBridge Scheduler schedule per hosted tier: staging is enabled after phase-one manual verification, while production remains `DISABLED` pending two healthy scheduled staging runs and a separate production release. The 14-day encrypted failure queue receives Scheduler delivery failures and accepted Lambda handler failures. Scheduler delivery retries are bounded at two; Lambda function-error retries are disabled. The `facts_lambda_name`, `facts_schedule_name`, and `facts_failure_queue_url` outputs are null on dev.

- `launch-campaign-<env>` RDS Proxy for staging/prod when `rds_proxy_enabled=true`: Lambda clients use IAM tokens and verified TLS; the proxy uses the dedicated `launch-campaign-db-proxy-<env>` credential secret for Postgres.

Before enabling the staging schedule, confirm migration 0021 and the facts UUID key parameter, then run `pnpm facts:forward:aws staging -- --dry` from `packages/launch-campaign-web`; the response should report `keyBinding: "would bind"` or `"matched"`. Repeat live invocations until all stream counts are zero. Asynchronously invoke the worker with an invalid payload and confirm one sanitized failure reaches `facts_failure_queue_url`; inspect without deleting it. After activation, confirm the backend publisher updates the worker ZIP and observe two healthy scheduled runs with no worker errors or new failure-queue arrivals.

Before the first production facts-worker infrastructure apply, run `pnpm metrics:check --require-forwarding --pre-provision-prod-facts` from the repository root. This checks the worker's future SSM capture source but uses the existing API Lambda for the database destination. After the production worker is created, rerun without `--pre-provision-prod-facts` to check its actual Lambda configuration; production scheduling remains disabled until a separate activation release.

## The API secret

The API Lambda reads static secrets from the `launch-campaign-api-<env>` secret as one JSON document, merged into its process env on cold start. Terraform sets infrastructure configuration directly on the function. Fill the secret before the first invoke:

```shell
aws secretsmanager put-secret-value \
  --secret-id launch-campaign-api-<env> --secret-string file://secrets.json
```

Or run `pnpm secrets:push <env>` in `packages/launch-campaign-web`: it reads `.env.secrets.<env>`, strips local-only keys, updates the API secret and the worker's delivery subset, then recycles their readers (API, authorizer and worker) with completion waits.

Terraform sets `DATABASE_CONNECTION_MODE`, proxy details, OG-image infrastructure, and certificates directly on the function; function env wins over same-named secret keys. The secret keeps `DATABASE_URL` for direct operation and rollback. Other keys (see `packages/launch-campaign-web/.env.example`): `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `TRUSTED_ORIGINS`, `X_CLIENT_ID`, `X_CLIENT_SECRET`, `INVITE_LINK_BASE_URL`, `INVITE_COOKIE_DOMAIN`, `XAI_API_KEY`, `XAI_IMAGE_MODEL`, `VAPID_PUBLIC_KEY`, and `VAPID_PRIVATE_KEY`.

The facts key is not in this document. The API and dedicated facts roles read the SSM SecureString `/obsidion/<env>/launch-campaign-facts/FACTS_UUID_KEY` in `eu-west-2` when the `lcw.facts-forward` task runs; see [Facts key](../../docs/analytics/campaign-dashboards.md#operating-the-forwarder).

## The database (staging/prod: RDS; dev: Neon)

Staging and prod run a dedicated private Postgres (`rds.tf`): a small VPC (two AZs, one NAT gateway), `db.t4g.micro` gp3 RDS with encryption, 7-day backups and deletion protection, and the API/worker Lambdas joined to the VPC; the origin authorizer remains outside it. RDS Proxy (`db-proxy.tf`) absorbs Lambda connection bursts with IAM-authenticated, TLS-only clients. Staging defaults to the proxy; prod remains direct until its explicit rollout. Dev has none of this and keeps Neon.

Terraform creates the proxy credential secret as an empty container. `pnpm exec tsx scripts/setup-database.ts <env>` (from `packages/launch-campaign-web`, over the tunnel below) creates the `campaign_app` role and fills this secret plus the API and worker `DATABASE_URL`s, reusing any saved password. `pnpm secrets:push` does not populate this secret.

### RDS Proxy rollout

An environment without a populated Proxy secret cannot safely provision and cut over in one apply. This sequence is only for greenfield or direct-only environments; staging has completed it and now needs no flags.

1. Apply with `-var rds_proxy_enabled=false -var database_connection_mode=direct`. This creates the empty Proxy secret without changing the database path.
2. Run `scripts/setup-database.ts <env>` (above): it creates `campaign_app` on greenfield, otherwise reuses the saved password, and writes `launch-campaign-db-proxy-<env>` when empty.
3. Apply with `-var rds_proxy_enabled=true -var database_connection_mode=direct` to provision the Proxy without moving traffic.
4. Wait for its target to report `AVAILABLE`, then smoke-test the still-direct Lambdas.
5. Apply with `-var rds_proxy_enabled=true -var database_connection_mode=rds-proxy-iam`, then repeat the smoke tests.

Keep the Proxy enabled after cutover. Once production passes, change its checked-in default so ordinary future applies are no-ops.

Operator access goes through the bastion (`rds.tf`): a `t4g.nano` in a private subnet with no public IP, no SSH keys, and no ingress rules; sessions ride SSM Session Manager, so IAM is the authorization and nothing is exposed to the network. The local prerequisite is the [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html) (`brew install --cask session-manager-plugin`). The master password is RDS-managed and rotating; only the one-time role bootstrap below uses it, and nothing running in AWS can read it. Migrations stay a Lambda invoke task (`src/api/aws/db-admin.ts`, IAM `lambda:InvokeFunction`) since the app's own `DATABASE_URL` covers them. Bring-up after the first apply:

```shell
# 0. Tunnel to Postgres via the bastion (leave running; resolves the instance id + host itself).
#    From packages/launch-campaign-web:
pnpm db:tunnel <env>   # staging|prod only; dev has no bastion

# 1. Create the static app role as the master user (master password from the managed secret;
#    idempotent apart from the password: re-run with ALTER ROLE ... PASSWORD to rotate):
APP_PW="$(openssl rand -base64 24 | tr -d '/+=')"
MASTER_PW="$(AWS_PROFILE=zkmoney-<env> aws secretsmanager get-secret-value \
  --secret-id "$(./iac/scripts/tf.sh <env> launch-campaign output -raw rds_master_secret_arn)" \
  --query SecretString --output text | jq -r .password)"
PGPASSWORD="$MASTER_PW" psql "host=127.0.0.1 port=15432 user=campaign_admin dbname=launch_campaign sslmode=require" <<SQL
CREATE ROLE campaign_app LOGIN PASSWORD '$APP_PW';
GRANT ALL ON DATABASE launch_campaign TO campaign_app;
GRANT ALL ON SCHEMA public TO campaign_app;
SQL

# 2. DATABASE_URL for the campaign secrets (.env.<env>, then pnpm secrets:push <env>):
#    postgres://campaign_app:$APP_PW@<rds_address output>:5432/launch_campaign?sslmode=verify-full&sslrootcert=/var/runtime/ca-cert.pem
#    (the Lambda nodejs22 runtime's trust store carries the RDS roots, so the URL verifies only there.)

# 3. Apply migrations (needs DATABASE_URL in the secret, so after secrets:push; re-run after
#    any deploy that ships new migration files). From packages/launch-campaign-web:
AWS_PROFILE=zkmoney-<env> pnpm db:migrate:aws <env>
```

The same tunnel serves any later ad-hoc psql (step 0, then connect to `127.0.0.1:15432` as either role). `sslmode=require` and not `verify-full` because through the tunnel the hostname is `127.0.0.1`, which the RDS certificate can't match. The same applies if the secret's `DATABASE_URL` is ever pointed at the tunnel: rewrite the host and replace its query with `sslmode=no-verify`, since `verify-full` fails on the hostname and the `sslrootcert` path exists only inside Lambda.

## The AWS front end

`frontend.tf` and `invite.tf` host the campaign's static bundle. Staging serves the canonical `launch.staging.zk.money`, `invite.staging.zk.money` and the scoped preview wildcard `*.launch.staging.zk.money` from AWS; dev serves the parallel `launch-aws.dev.zk.money` beside Vercel's `launch.dev.zk.money` until its own cutover. The wallet tier's preview distribution holds `*.staging.zk.money` in the same account, so the exact invite alias and record win over it.

Prod defaults to `launch.zk.money`: applying this root creates its certificate, CloudFront alias and Route 53 A/AAAA aliases. An existing CNAME at that name must be removed before creating the aliases. Basic auth is required by default; populate the KeyValueStore keys below before expecting the site to serve. Set `site_domain=""` to provision without the custom hostname.

```text
Route 53 -> CloudFront, site distribution (viewer-request function on every behavior)
  /api/*      -> the campaign API (api_domain, else the execute-api endpoint)
  /invite/*   -> the campaign API
  everything  -> private S3 bucket through Origin Access Control
Route 53 -> CloudFront, invite distribution (bare-domain invite links)
  /<code>     -> the campaign API, as /invite/<code>
  /@<tag>     -> the campaign API, as /invite/@<tag>
  everything  -> 302 to the site
Route 53 -> CloudFront, shared staging preview distribution
  pr-<n>.launch.staging.zk.money -> previews/pr-<n>/ in the private site bucket
  /api/* and /invite/*           -> the deployed staging API
Route 53 (iac/accounts/prod) -> CloudFront, apex landing distribution (prod)
  /            -> one fixed HTML document with the site's card; its script redirects to the site
  /robots.txt  -> allows every crawler
  everything   -> 302 to /
```

The API behaviors use `Managed-CachingDisabled` and `Managed-AllViewerExceptHostHeader`: every method, every viewer header except `Host` (API Gateway needs its own), all cookies and query strings, plus CloudFront's viewer-location headers, which the API reads for invite geo attribution. CloudFront removes a viewer's `x-real-ip` and only appends to `x-forwarded-for`, so the function deletes the viewer's `x-forwarded-for` and writes the address it saw into `x-campaign-viewer-ip`; the API believes that header only behind the stamp. It also writes the site host into `x-forwarded-host`, which the API matches against `BETTER_AUTH_URL` and the exact entries of `TRUSTED_ORIGINS` to keep an invite visitor on the host they arrived through, and drops `x-vercel-ip-*`, the API's geo fallback, so a viewer cannot supply them. The browser stays on one origin: no CORS is involved. `packages/launch-campaign-web/tests/cloudfront-function.test.ts` drives both function modes against the shared `lib/basicAuth.ts` and `lib/originTrust.ts` rules, so the edges cannot drift silently.

Static behaviors: `/assets/*` uses `Managed-CachingOptimized` (immutable hashed files); everything else uses a policy that honors the object's own `Cache-Control` and otherwise caches for at most a minute, so an upload that forgot its headers cannot pin a stale `index.html` for a day.

Every environment defaults all four hostnames, so an ordinary prod apply enables the site, API, CDN and invite hosts and their certificates and records: `launch.zk.money`, `api.launch.zk.money`, `cdn.launch.zk.money`, `invite.zk.money`. Pass `-var <name>=""` to opt any of them out (`invite_domain` needs `site_domain`). Invite links default to `invite.staging.zk.money` on staging and `invite-aws.dev.zk.money` on dev, which still runs beside Vercel; generated links follow the API's `INVITE_LINK_BASE_URL` (unset on dev and staging, so they use the path flavor and the invite host is reachable by hand only). Cutting a remaining hostname over is the section below; the `.<env>.zk.money` `INVITE_COOKIE_DOMAIN` spans both hosts.

### Differences from the Vercel host

- No `/?user=&pass=` root bypass: the credentials would ride in URLs and logs. The root OG card cannot be previewed while the gate is on.
- On Vercel the invite hostname also serves the app for non-link paths; here they redirect to the site.
- Sign-in is bound to `BETTER_AUTH_URL`: better-auth's SIWE plugin accepts only messages whose domain is that host. The client therefore signs the host of `VITE_SITE_ORIGIN`, so a bundle built with the canonical origin signs in from either host; `index.html`'s OG tags then name the canonical host too.
- The staging passkey rpId, `staging.zk.money`, is a registrable suffix of the AWS hostname, so passkeys created on either host verify on both.
- Sessions are host-only cookies and push subscriptions are per origin: signed in on one host is not signed in on the other.

### Edge secrets (KeyValueStore)

Both keys must exist before the hosts serve anything useful: the site and valid invite-host links answer `503` until `basic-auth` exists (while `basic_auth_required` holds), and `/api/*`, `/invite/*` and valid invite-host links answer `503` until `origin-secret` exists. Neither enters Terraform state.

`basic-auth` holds the full expected `Authorization` value. A header login is remembered: the `launch-campaign-frontend-<env>-viewer-response` function (default behavior of the site, preview and invite distributions) sets a one-year `__Host-basic-auth` cookie holding a SHA-256 of that value, and the viewer-request function accepts it in place of the header. Rewriting the key revokes those cookies; with the key deleted and `basic_auth_required = false` the cookie is never read. All invite landing-page flavors follow the curtain until launch; only their static OG images stay public so preview crawlers can fetch them directly.

```shell
ENV=staging
KVS_ARN="$(./iac/scripts/tf.sh "$ENV" launch-campaign output -raw frontend_auth_kvs_arn)"
ETAG="$(AWS_PROFILE="zkmoney-$ENV" aws cloudfront-keyvaluestore describe-key-value-store \
  --region us-east-1 --kvs-arn "$KVS_ARN" --query ETag --output text)"
read -r -p "User: " AUTH_USER
read -r -s -p "Password: " AUTH_PASS; echo
AUTH_VALUE="Basic $(printf '%s' "$AUTH_USER:$AUTH_PASS" | base64)"
AWS_PROFILE="zkmoney-$ENV" aws cloudfront-keyvaluestore put-key --region us-east-1 \
  --kvs-arn "$KVS_ARN" --if-match "$ETAG" --key basic-auth --value "$AUTH_VALUE"
unset AUTH_USER AUTH_PASS AUTH_VALUE
```

Set `basic_auth_required = false` only when intentional public access begins; deleting the key while it holds fails closed. Delete an obsolete key with `delete-key --key basic-auth` and a fresh ETag.

`origin-secret` holds the same value as `CAMPAIGN_ORIGIN_SECRET` in the API secret. The function stamps every API-bound request and returns 503 if its key is missing. API Gateway rejects missing/incorrect stamps before invoking the API; the application also rejects before DB-backed rate limiting. Only matching stamps authenticate forwarded viewer addresses.

```shell
ETAG="$(AWS_PROFILE="zkmoney-$ENV" aws cloudfront-keyvaluestore describe-key-value-store \
  --region us-east-1 --kvs-arn "$KVS_ARN" --query ETag --output text)"
read -r -s -p "CAMPAIGN_ORIGIN_SECRET: " ORIGIN_SECRET; echo
AWS_PROFILE="zkmoney-$ENV" aws cloudfront-keyvaluestore put-key --region us-east-1 \
  --kvs-arn "$KVS_ARN" --if-match "$ETAG" --key origin-secret --value "$ORIGIN_SECRET"
unset ORIGIN_SECRET
```

`CAMPAIGN_ORIGIN_SECRET_PREVIOUS` allows temporary rotation overlap in the API and authorizer. Mismatched stamps are rejected; gateway authorizer results are cached for 300 seconds. After each reader update (`pnpm secrets:push "$ENV"`), clear those results before switching the KVS value; repeat after removing the previous stamp so no cached allow survives its retirement:

```shell
API_ID="$(./iac/scripts/tf.sh "$ENV" launch-campaign output -raw api_gateway_id)"
AWS_PROFILE="zkmoney-$ENV" aws apigatewayv2 reset-authorizers-cache \
  --api-id "$API_ID" --stage-name '$default'
```

### Publish a bundle

Canonical site and service inputs are variables of the GitHub environment `launch-campaign-<env>`: the public `VITE_*` values the bundle reads (`VITE_SITE_ORIGIN` must stay on the API's `BETTER_AUTH_URL` origin, because the sign-in message names its host) and `AWS_DEPLOY_ROLE_ARN`. `VITE_WALLET_URL` is required: staging uses `https://wallet.staging.zk.money`; production uses `https://wallet.zk.money`. The workflow selects `VITE_PASSKEY_ENVIRONMENT` from its deployment target: staging uses RP `staging.zk.money`; production uses RP `auth.zk.money`. It ignores environment RP overrides and validates the built target before publication. See the [web passkey RP runbook](../../docs/account/web-passkey-rps.md) for deployment order. The `publish` job of `deploy-launch-campaign.yml` runs inside that environment, exports the `VITE_*` variables, builds, asserts they are baked in, and runs `scripts/publish-frontend.ts`: hashed assets first, the unhashed root next and `index.html` last, with the right content types and cache headers, then an invalidation. Bucket and distribution come from the SSM facts this root publishes (`/launch-campaign/<env>/facts/frontend/*`), so nothing is pasted in, and an `index.html` built for another origin is refused. An operator runs the same two commands, including for prod, which has no CI role yet:

```shell
cd packages/launch-campaign-web
pnpm build:frontend staging              # exports launch-campaign-staging's VITE_ variables via gh, then pnpm build
pnpm publish:frontend staging            # AWS_PROFILE defaults to zkmoney-staging; --dry-run prints the plan
```

PR previews use the same publisher with `--preview pr-<number>`. The untrusted CI workflow builds `dist/` from the PR head with public `LAUNCH_CAMPAIGN_PREVIEW_*` variables in the GitHub `Preview` environment; the trusted deploy workflow checks that those values match staging's `VITE_*` configuration, then publishes the artifact to the deterministic prefix without invalidating CloudFront. Preview entrypoints are `no-store`, the daily `cleanup-previews.yml` job deletes preview prefixes with no uploads in the last three days, and the 14-day `previews/` lifecycle is a safety net.

Adding an environment: create the GitHub environment `launch-campaign-<env>` with its deployment-branch policy, set its `VITE_*` variables and `AWS_DEPLOY_ROLE_ARN` (`gh variable set ... --env launch-campaign-<env>`), and apply this root so the role trusts the environment subject.

Canonical files are never deleted: older hashed assets keep serving viewers on a cached `index.html`, and with versioning on, restoring a previous `index.html` is a safe rollback. Only disposable preview prefixes expire or are removed.

### Backend configuration and smoke checks

Add the `site_url` output to the API secret's `TRUSTED_ORIGINS`, plus `https://*.launch.staging.zk.money` on staging, then recycle the API Lambda (`pnpm secrets:push <env>`). Better Auth rejects state-changing requests from an origin it does not list. Keep `BETTER_AUTH_URL` and `VITE_SITE_ORIGIN` on the canonical site origin; previews deliberately sign that canonical domain while CloudFront transports their same-origin API requests to staging.

```shell
SITE_URL="$(./iac/scripts/tf.sh staging launch-campaign output -raw site_url)"
INVITE_URL="$(./iac/scripts/tf.sh staging launch-campaign output -raw invite_url)"
curl -I "$SITE_URL/"
curl -I "$SITE_URL/assets/<built-wasm-name>.wasm"
curl -sS -o /dev/null -w '%{http_code}\n' -u user:pass "$SITE_URL/api/auth/get-session"   # 200, not 503
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' "$INVITE_URL/"                  # 302 to the site
DEPLOYED_URL="$SITE_URL" DEPLOYED_BASIC_AUTH=user:pass pnpm --filter @obsidion/launch-campaign-web test
```

Verify `Content-Type: application/wasm`, compressed asset responses, sign-in from this host, Better Auth cookies, an invite visit through `$INVITE_URL/<code>` landing back on `$SITE_URL` with its country/city recorded, per-viewer `RateLimit-Remaining` (two browsers must not share a budget), passkey creation, eligibility proving, and Web Push before considering a DNS cutover.

### Cutting a hostname over from Vercel

The hostname's own certificate cannot issue while its Vercel CNAME exists: the CAA lookup follows the CNAME to Vercel's CA policy (`globalsign.com`, `sectigo.com`), which excludes Amazon. Where the account holds the wallet tier's `*.<zone>` certificate (staging does), the switch is three applies with no gap; without one (dev), skip step 1 and accept the minutes ACM needs after step 2.

```shell
CERT="$(AWS_PROFILE=zkmoney-staging aws acm list-certificates --region us-east-1 --query "CertificateSummaryList[?DomainName=='*.staging.zk.money'].CertificateArn" --output text)"
# 1. CloudFront accepts the Host before DNS moves; Vercel still serves.
./iac/scripts/tf.sh staging launch-campaign apply -var site_certificate_arn="$CERT" -var 'site_aliases=["launch.staging.zk.money"]'
# 2. The Vercel CNAME goes; cached answers (TTL 300) keep landing on Vercel for a few minutes.
./iac/scripts/tf.sh staging launch-campaign apply -var site_certificate_arn="$CERT" -var 'site_aliases=["launch.staging.zk.money"]' -var web_domain=""
# 3. launch.staging becomes the site. The A/AAAA records follow site_domain, so launch-aws stops
#    resolving here; site_aliases adds CloudFront aliases and certificate names only, never DNS.
./iac/scripts/tf.sh staging launch-campaign apply -var site_certificate_arn="$CERT" -var site_domain=launch.staging.zk.money -var web_domain=""
```

Then bake the new values as that environment's defaults (`default_site_domains`, `web_domain`), so the `-var`s disappear, and take the parallel name out of the API secret's `TRUSTED_ORIGINS`. `BETTER_AUTH_URL`, `VITE_SITE_ORIGIN`, cookies, passkeys and push subscriptions all keep working: the origin string never changed. Rollback is the reverse: put `web_domain` back and `site_domain` on the parallel name. Once the CNAME is gone, an apply without `site_certificate_arn` issues the root's own certificate again (the CAA climb now stops at the zone) and moves the distributions onto it.

### The apex landing

`zk.money` and `www.zk.money` serve the same document. It contains no application code: a title, the site's OG and Twitter `summary_large_image` tags, and a redirect for browsers.

- `og:url` is the first `apex_domains` entry (`https://zk.money/`). `og:image` is the site's `/og.png` (`https://launch.zk.money/og.png`), the same `public/og.png` that `index.html` and the invite landing's fallback card name. The title, description, image alt and image size match `index.html`; `packages/launch-campaign-web/tests/apex-cloudfront-function.test.ts` fails when they drift and checks the size against the PNG header.
- Crawlers read the tags from the HTML. None of them needs scripting.
- A browser runs the page's script, which calls `location.replace` with the site root plus the page's query string, so `utm_source` and `invite` reach the site's attribution code. Without scripting, a `<noscript>` refresh opens the site root without the query string. The path and the fragment are dropped. The function writes nothing from the request into a response.
- Only the root keeps the query string. Every other path, on either host, returns 302 to `https://zk.money/` without it, so a tagged link (`utm_source`, `invite`) must point at `https://zk.money/` or `https://www.zk.money/` with no path.
- The site sees `https://zk.money/` as the referrer, not the page that linked to the apex. A post on X that links the apex is attributed to `x-post` only when the link carries `?utm_source=x-post`.
- `/robots.txt` allows every crawler. The distribution accepts only `GET` and `HEAD`.
- The campaign WAF ACL applies, so on prod a viewer in a blocked region gets the same 403 at the apex as at the site. There is no basic-auth curtain: the document shows only the public card, which the site already serves to Twitterbot, and a browser then reaches the site's curtain. The site distribution serves the image, so its geo rules also apply to the crawlers that fetch it: a crawler in a blocked region gets no image.

#### Cutting the apex over (prod)

`iac/accounts/prod/dns.tf` points `zk.money` and `www.zk.money` at `dbxgvn2ahohf9.cloudfront.net` and `df5s6hcxbm1xr.cloudfront.net`, which serve a redirect to the Aztec Connect ejector. This repository does not manage those distributions. Both names answer through CloudFront, so a distribution holds each of them, and CloudFront refuses an alias that another distribution holds. Comments in `dns.tf` refer to an "old account", but these steps do not assume which AWS account holds the names; how a name moves depends on that account, and step 3 finds it.

On prod both names are in `apex_held_domains`, so the distribution is created without them. Terraform sets its aliases only at creation (`ignore_changes`), and a held name is attached only by CloudFront's alias operations. A configuration change, from any checkout, never adds or removes a name after that, so the names can move one at a time and days apart. An apply that updates the distribution for another reason still sends the aliases it read when it planned, and a move that lands between that plan and the update is detached, and the name then serves from no distribution until it is attached again. So while a move can land (a Support case is open, or a move is under way), do not apply a plan that changes `aws_cloudfront_distribution.apex`, and plan again after every move before applying.

1. Check the prod account's certificates for these names (read-only, prod credentials):

   ```shell
   AWS_PROFILE=zkmoney-prod aws acm list-certificates --region us-east-1 \
     --query "CertificateSummaryList[?DomainName=='*.zk.money' || contains(SubjectAlternativeNameSummaries, '*.zk.money') || contains(SubjectAlternativeNameSummaries, 'zk.money')].[CertificateArn,DomainName,SubjectAlternativeNameSummaries,Status]"
   ```

   ACM uses one validation record per name per account, and `*.zk.money` shares its record with `zk.money`. The prod app tier issues `*.zk.money` in this account (`iac/modules/app-tier/dns.tf`), so it already writes the record a `zk.money` certificate needs. `apex_shared_validation_domains` therefore defaults to `zk.money` on prod: this root validates its certificate against that record but never writes or deletes it, so disabling the landing or changing its certificate cannot remove the record the app tier's renewals use. This root writes only the `www.zk.money` record.
   - An `ISSUED` certificate for `*.zk.money` or `zk.money` is listed: keep the default. The new certificate reuses that certificate's validation record; check that the record resolves (`aws acm describe-certificate --region us-east-1 --certificate-arn <arn> --query 'Certificate.DomainValidationOptions[].ResourceRecord'` gives its name).
   - Neither is listed: no certificate in this account uses the record, so probably no root writes it. Pass `-var 'apex_shared_validation_domains=[]'` in step 2, and set it for prod in code before any later apply: an apply without it deletes the `zk.money` validation record, which this certificate's renewal needs (the plan shows the destroy). With the default, the certificate stays pending and the apply fails when ACM validation times out, before the distribution exists.
   - A listed certificate covers both `zk.money` and `www.zk.money`: you can pass its ARN as `apex_certificate_arn` instead. This root then issues no certificate and writes no validation record. Keep passing it until the code sets it for prod.
2. Apply this root on prod, as in "Apply" above. It creates the function and the distribution without aliases, the certificate and its `www.zk.money` validation record unless `apex_certificate_arn` is set, and the TXT records `_.zk.money` and `_www.zk.money` that name the distribution's domain. CloudFront reads those records only for a move between accounts. From a region the WAF does not block, check the document through the distribution's own hostname:

   ```shell
   DIST="$(./iac/scripts/tf.sh prod launch-campaign output -raw apex_distribution_domain_name)"
   curl -sS "https://$DIST/" | grep -E 'og:|twitter:'
   curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' "https://$DIST/x"   # 302 https://zk.money/
   ```

3. Prerequisite for any move: find the distribution and account that hold each name. The command needs the distribution and certificate from step 2:

   ```shell
   ID="$(./iac/scripts/tf.sh prod launch-campaign output -raw apex_distribution_id)"
   for NAME in zk.money www.zk.money; do
     AWS_PROFILE=zkmoney-prod aws cloudfront list-conflicting-aliases --distribution-id "$ID" --alias "$NAME"
   done
   ```

   Each item gives the holding distribution ID and account ID, partly masked. Compare the account ID with the prod account (`expected_account_ids.prod` in `variables.tf`). Record the result with the cutover. Do not move a name until its holder is known.
4. Move each name by the path that matches step 3. Each name can follow its own path and schedule.
   - Held by a prod-account distribution: run `associate-alias` with prod credentials. The source stays enabled, and the caller also needs `cloudfront:UpdateDistribution` on the source. The TXT record is not used.

     ```shell
     AWS_PROFILE=zkmoney-prod aws cloudfront associate-alias --alias "$NAME" --target-distribution-id "$ID"
     ```

   - Held by another account that you can use: disable the source distribution in that account and wait until it is deployed, then run the same `associate-alias` command with prod credentials. CloudFront checks the name's TXT record. The name does not serve between the disable and the move.
   - Held by another account that you cannot use: open an AWS Support case from the prod account and ask them to move the name to `$ID`. The name's TXT record is the ownership proof; keep the name in `apex_held_domains` until the move completes.
   - Not listed: nothing holds the name. `associate-alias` is documented for moving a held name; add a free name with `aws cloudfront update-distribution`.

   After each move, confirm the alias is on the distribution before changing its DNS record, and plan again before any apply of this root:

   ```shell
   AWS_PROFILE=zkmoney-prod aws cloudfront get-distribution --id "$ID" --query 'Distribution.DistributionConfig.Aliases.Items'
   ```

5. For each moved name, point its alias record in `iac/accounts/prod/dns.tf` at `apex_distribution_domain_name` (`""` in `a_alias_records` and `aaaa_alias_records`; `"www"` in `a_alias_records`, and add it to `aaaa_alias_records`) and apply that root. Until then the record names the source distribution. CloudFront's documentation says it serves a name from the distribution that holds it as an alias, whichever CloudFront domain the request resolved through, so a moved name reaches this distribution before this step. This step removes the dependency on the source distribution's domain name.
6. Check the live hosts, including a link-preview validator for the card:

   ```shell
   curl -sS https://zk.money/ | grep -E 'og:|twitter:'
   curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://www.zk.money/x   # 302 https://zk.money/
   ```

7. Once both names have moved, change the prod default of `apex_held_domains` (in `apex.tf`) to `[]` to remove the TXT records. The records are harmless until then, and removing a name from the list never detaches it.

`old.zk.money` points at a third distribution, `d1duyizygu40we.cloudfront.net`, and is not part of this cutover. Over TLS it presents the same `zk.money` / `*.zk.money` certificate as the apex and `www` present before the move. `dns.tf` keeps an ACM validation CNAME that its comment attributes to the old account's certificate; leave it in place. Before the first move, `-var 'apex_domains=[]'` removes everything this section added. After a move, destroying the distribution takes the moved names offline, and moving a name back depends on the account that held it; changing the function is the faster fix.

Other environments can opt in with names inside their own zone that nothing else holds, for example `-var 'apex_domains=["landing.staging.zk.money"]'` on staging: those names are aliases from creation and need no TXT record, and their DNS record belongs to that account's root. A held name whose ownership record would fall outside the zone this root writes to, such as the delegated zone's own apex `staging.zk.money`, is refused at plan time.

### Retiring Vercel

AWS PR previews have replaced the Vercel preview job; `ci-vercel-pages.yml` now builds only the desktop download project. Full Vercel retirement waits for the separate dev-slot cutover:

1. Add an explicit AWS `dev` slot matching the old dev behavior and move `launch.dev.zk.money` to its site distribution.
2. In `packages/launch-campaign-web`, delete `vercel.ts`, `middleware.ts`, `scripts/deploy-frontend.ts`, the `@vercel/config` dependency and `tests/origin-stamp.test.ts`. Drop the `x-vercel-ip-*` fallbacks in `src/api/app.ts`.
3. In this root, remove `web_domain` / `web_vercel_target` and the `web` record; update the remaining CAA comments.
4. Delete `VERCEL_LAUNCH_CAMPAIGN_PROJECT_ID` and any launch-only Vercel environment configuration. Delete the shared Vercel token/org secrets only if the desktop workflow no longer uses them; then remove the Vercel project.
5. Update the remaining Vercel references in `packages/launch-campaign-web/README.md`, this README, `iac/README.md`, and the staging runbook.

## Wiring into Vercel

Until the dev cutover, Vercel only needs what the dev front-end build and edge middleware read:

| Env var                 | Value                                                                              |
| ----------------------- | ---------------------------------------------------------------------------------- |
| `CAMPAIGN_API_ORIGIN`   | `https://<api_domain>` (alias record managed in `api.tf`)                          |
| `INVITE_LINK_BASE_URL`  | the invite domain (middleware); also goes in the API secret                        |
| `BASIC_AUTH_USER/_PASS` | the Vercel basic-auth curtain (middleware only; the API ignores these keys)       |

## Access keys for out-of-AWS writers

Access keys are deliberately not managed here (they would land in TF state). Create one out-of-band where needed:

```shell
aws iam create-access-key --user-name launch-campaign-og-writer-<env>
```

| Env var                         | Value                                           |
| ------------------------------- | ----------------------------------------------- |
| `OG_IMAGE_BUCKET`               | `bucket_name` output                            |
| `OG_IMAGE_S3_REGION`            | `bucket_region` output                          |
| `OG_IMAGE_S3_ACCESS_KEY_ID`     | from `create-access-key`                        |
| `OG_IMAGE_S3_SECRET_ACCESS_KEY` | from `create-access-key`                        |
| `OG_IMAGE_PUBLIC_BASE_URL`      | `cdn_url` output where the CDN is enabled       |
| `PUSH_SQS_QUEUE_URL`            | `push_queue_url` output                         |
| `PUSH_SQS_REGION`               | `bucket_region` output                          |

The `PUSH_SQS_*` pair feeds the broadcast CLI and worker (`pnpm push:broadcast` / `pnpm push:worker`), wherever those run. Their AWS credentials come from the ambient chain: an SSO profile locally, or standard `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` on hosts that need a static key (mint one on the `push_user_name` IAM user with `create-access-key`).
