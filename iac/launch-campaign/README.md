# iac/launch-campaign

Per-environment AWS resources for the launch campaign (see `packages/launch-campaign-web`): the campaign API (Lambda + API Gateway HTTP API + KMS key + Secrets Manager secret), the S3 bucket + writer IAM user for invite-link OG card images, the SQS queue (+ DLQ + IAM user) that fans out web push notification broadcasts, the invite host, and the campaign's old site hosts, which now redirect to the wallet's origin (`frontend.tf`, `invite.tf`; see "The AWS front end" below). The bundle itself is served by the wallet's CDN under `/launch` ([docs/campaign/same-origin.md](../../docs/campaign/same-origin.md)).

One root, three environments (`dev`, `staging`, `prod`), each in its **own AWS account** with its own state. The account interlock in `main.tf` refuses a mismatched `-var environment` before anything is planned. Staging and prod run every regional resource in `us-east-1` (`aws_region`, validated to a US region): their database holds user emails and IPs, which must reside in the US. Dev stays in `eu-west-2`; its data lives in Neon. Terraform state buckets stay in `eu-west-2`.

For the end-to-end staging sequence (init through deploy and smoke test), see [launch-campaign-staging-deploy-runbook.md](../docs/launch-campaign-staging-deploy-runbook.md).

## Apply

Build the Lambda bundles first (local artifacts, not committed). The three functions
`ignore_changes` on `filename` and `source_code_hash`, so an apply against an existing function
never touches its code — but a **create** ships whatever ZIP is on disk, and that covers a
replacement as much as a greenfield apply (`function_name` and `package_type` force one, as does
`-replace`), where CI's placeholders are empty files. Never apply without building:

```shell
cd packages/launch-campaign-web
pnpm build:api-lambda    # dist-lambda/api-lambda.zip  -> api.tf + authorizer.tf
pnpm build:push-lambda   # dist-lambda/push-lambda.zip -> lambda.tf
```

Staging also applies on a push to `next` (`deploy-launch-campaign-infra.yml`), under the tier's shared `github-actions-admin-staging` — the same identity every other canonical deploy uses, trusted on this root's own `launch-campaign-staging` environment as well as `staging` (`iac/accounts/staging`). Prod stays operator-applied.

Then run via the per-env wrapper (`iac/scripts/tf.sh`): it keeps each environment's local terraform data in its own `TF_DATA_DIR` (`.terraform-<env>`, gitignored) so all environments stay initialized side by side, injects that environment's backend bucket/key on `init`, appends `-var environment=<env>`, and defaults `AWS_PROFILE` to `zkmoney-<env>`:

```shell
./iac/scripts/tf.sh <env> launch-campaign init   # once per environment
./iac/scripts/tf.sh <env> launch-campaign apply
```

(Raw `terraform` still works with the `-backend-config` flags in `main.tf`'s header, at the cost of re-running `init` on every environment switch.)

The API's custom domain (the origin the wallet CDN's `/launch/api/*` behavior targets) is driven by `api_domain`. Dev and staging need no flags: the domain defaults to `api.launch.<env>.zk.money`, and its certificate, validation records and alias record are created in the zone the account root owns (`iac/accounts/<env>`, looked up by name — apply that root first; `-var api_domain=""` opts out, leaving just the execute-api endpoint). Prod's zone is the `zk.money` apex (`iac/accounts/prod`) and is wired the same way, its default dropping the environment segment: `api.launch.zk.money`. With a custom domain, execute-api is disabled and `api_endpoint` is null. Without one, execute-api remains CloudFront's stamped origin. Run smoke tests through the site URL; all API origins require the edge stamp. Redeploying API code is `pnpm deploy:backend <env>`, not an apply: the function ignores `filename` and `source_code_hash`, so a rebuilt zip reaches it only through `update-function-code`.

Switching environments is just running the wrapper with the other environment name; no re-init needed once each has been initialized.

## What it creates

- A shared CloudFront WAF ACL for the site, preview and invite hosts: count mode by default, scoped rate limiting and 30-day redacted logs. Sampling is disabled; the OG CDN is excluded.
- `launch-campaign-authorizer-<env>` Lambda (`authorizer.tf`): a 128 MB / 5 s origin-stamp checker from the API ZIP, outside the VPC. API Gateway requires a valid stamp before invoking the API; the app checks again before DB-backed rate limiting. Two stamps: `CAMPAIGN_ORIGIN_SECRET` (the canonical edges, any host) and, on prod, `CAMPAIGN_PREVIEW_ORIGIN_SECRET`, accepted only when `x-forwarded-host` is `wallet-pr-<n>.preview.zk.money` — the prod-backed PR previews the staging account hosts (`iac/zkmoney-app`). The gateway keys its 300 s result cache on both headers, so every stamping edge must send `x-forwarded-host` (the CloudFront functions write it).
- `launch-campaign-api-<env>` Lambda (`api.tf`): the whole campaign backend (`src/api/lambda.ts`, Node 22) behind an API Gateway HTTP API with payload v2 and a `$default` route/stage, access-logged to CloudWatch. Its role is least-privilege: its own log group, `kms:Encrypt`/`kms:Decrypt` on the campaign key, `GetSecretValue` on the campaign secret, OG-bucket read/write, and async self-invocation (off-request OG card generation). Plus the `alias/launch-campaign-api-<env>` KMS CMK (rotation enabled; encrypts the X OAuth tokens at rest) and the `launch-campaign-api-<env>` Secrets Manager secret.
- `zkmoney-launch-campaign-og-<env>-<region>` bucket, BucketOwnerEnforced, ACLs blocked. Objects under `og/*` are public-read via bucket policy: link previews (Slack, iMessage, X) fetch `og:image` unauthenticated.
- A CloudFront distribution in front of the bucket (`cdn.tf`; `cdn.launch.<env>.zk.money`, prod `cdn.launch.zk.money`) reading via Origin Access Control, with the same variable scheme as the API domain: every environment defaults on, its us-east-1 certificate and alias records created in the account root's zone, `-var cdn_domain=""` opts out. Set `OG_IMAGE_PUBLIC_BASE_URL` to the `cdn_url` output so served card URLs go through it; direct S3 read keeps working either way.
- The campaign's DNS (`dns.tf`): API, CDN, the old site, invite, and staging preview-wildcard certificates with their validation records and aliases. The legacy `web_domain` / `web_vercel_target` record remains on dev; nothing serves it.
- `launch-campaign-og-writer-<env>` IAM user with `GetObject`/`PutObject` on `og/*` and `ListBucket` (so a missing-key `HeadObject` answers 404, which the app's exists-check requires). The deployed API writes with its Lambda role instead; the user is for writers outside AWS.
- `zkmoney-launch-campaign-push-<env>` SQS queue (long polling, 60s visibility timeout) with a DLQ redrive after 5 receives, plus the `launch-campaign-push-<env>` IAM user (send + receive + delete) for out-of-AWS senders that need static credentials; the broadcast CLI and dev drain otherwise use the ambient credential chain.
- `launch-campaign-ci-deploy-<env>` IAM role (dev/staging only; `oidc.tf`): a code-only OIDC role (API, worker and authorizer updates, this root's front-end bucket, invalidations, SSM facts). No workflow assumes it any more: the canonical deploys read the `launch-campaign-<env>` environment's `AWS_DEPLOY_ROLE_ARN`, which points at the tier admin role, and the campaign's front end and PR previews publish into the wallet's buckets under the wallet tier's roles. It goes with the front-end decommission. Code deploys and applies do not race: those functions `ignore_changes` on their zip attrs, so an apply against an existing environment leaves CI's code in place.
- `launch-campaign-ci-plan-staging` IAM role (staging only; `plan-role.tf`): the read-only identity `ci-infra.yml`'s `plan-staging-campaign` job assumes on a pull request to `terraform plan` this root, trusted on subject `repo:<repo>:pull_request`. Enumerated reads plus the root's own state key; `secretsmanager:GetSecretValue` is deliberately absent, since an unmerged pull request can assume it. Point the `AWS_LAUNCH_CAMPAIGN_PLAN_ROLE_STAGING` repo secret at the `ci_plan_role_arn` output. No apply job exists — applies stay operator-run.
- `zkmoney-launch-campaign-frontend-<env>-<region>` bucket + `launch-campaign-frontend-<env>` CloudFront distribution (`frontend.tf`): the campaign's old site host, now a redirect. Its viewer-request function answers every request with a 301 to the same path and query under `/launch` on the wallet host (`wallet_host`, defaulting per environment), so invite `?ref=` links and share links in the wild keep working. Staging's shared wildcard preview distribution for `pr-<number>.launch.staging.zk.money` redirects each host to `https://wallet-pr-<number>.staging.zk.money/launch` the same way. The bucket and the origin stay until the decommission; nothing is published to them. Hostnames: prod `launch.zk.money`, staging `launch.staging.zk.money`, dev `launch-aws.dev.zk.money`.
- `launch-campaign-frontend-<env>` invite distribution (`invite.tf`; `invite_domain`, staging `invite.staging.zk.money`, prod `invite.zk.money`, dev `invite-aws.dev.zk.money`): the bare-domain invite flavor, API as its only origin, the function in `invite` mode applying this root's KeyValueStore basic-auth curtain and turning `<host>/<code>` into the stamped `/invite/<code>` and `<host>/@<tag>` into `/invite/@<tag>`, while redirecting other paths to the campaign on the wallet host. Only the configured invite Host is accepted (case-insensitively); raw CloudFront and explicit-port Host values return 403. Shares the site certificate as a SAN.
- `launch-campaign-push-worker-<env>` Lambda + SQS event source mapping: the serverless queue consumer (batch size 10, `ReportBatchItemFailures`, max concurrency 5). Its secret contains `DATABASE_URL` and VAPID values; Terraform sets the database connection mode and proxy details.
- `launch-campaign-<env>` RDS Proxy for staging/prod when `rds_proxy_enabled=true`: Lambda clients use IAM tokens and verified TLS; the proxy uses the dedicated `launch-campaign-db-proxy-<env>` credential secret for Postgres.

## The API secret

The API Lambda reads static secrets from the `launch-campaign-api-<env>` secret as one JSON document, merged into its process env on cold start. Terraform sets infrastructure configuration directly on the function. Fill the secret before the first invoke:

```shell
aws secretsmanager put-secret-value \
  --secret-id launch-campaign-api-<env> --secret-string file://secrets.json
```

Or run `pnpm secrets:push <env>` in `packages/launch-campaign-web`: it reads `.env.secrets.<env>`, strips local-only keys, updates the API secret and the worker's delivery subset, then recycles their readers (API, authorizer and worker) with completion waits.

Terraform sets `DATABASE_CONNECTION_MODE`, proxy details, OG-image infrastructure, and certificates directly on the function; function env wins over same-named secret keys. The secret keeps `DATABASE_URL` for direct operation and rollback. Other keys (see `packages/launch-campaign-web/.env.example`): `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `TRUSTED_ORIGINS`, `X_CLIENT_ID`, `X_CLIENT_SECRET`, `INVITE_LINK_BASE_URL`, `INVITE_COOKIE_DOMAIN`, `XAI_API_KEY`, `XAI_IMAGE_MODEL`, `VAPID_PUBLIC_KEY`, and `VAPID_PRIVATE_KEY`.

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

The bundle is served by the wallet's CDN under `/launch` (`iac/modules/app-tier/modules/web-wallet`, applied through `iac/zkmoney-app`): the `launch/` subtree of the wallet's bucket, `/launch/api/*` and `/launch/invite/*` proxied to this root's API with the prefix stripped and the origin stamp added from the wallet distribution's KVS. This root keeps three edges: the invite host, and the campaign's old site and preview hosts as redirects.

```text
Route 53 -> CloudFront, invite distribution (bare-domain invite links)
  /<code>     -> the campaign API, as /invite/<code>
  /@<tag>     -> the campaign API, as /invite/@<tag>
  everything  -> 302 to <wallet host>/launch<path>
Route 53 -> CloudFront, site distribution (launch.<zone>)
  everything  -> 301 to https://<wallet host>/launch<path>?<query>, cached five minutes
Route 53 -> CloudFront, shared staging preview distribution
  pr-<n>.launch.staging.zk.money -> 301 to https://wallet-pr-<n>.staging.zk.money/launch<path>?<query>
```

`wallet_host` names the redirect target (defaults: prod `wallet.zk.money`, staging `wallet.staging.zk.money`, dev none, which answers 404); the `frontend/site-url` SSM fact carries the resulting `https://<wallet host>/launch`. The invite behavior uses `Managed-CachingDisabled` and `Managed-AllViewerExceptHostHeader`: every method, every viewer header except `Host` (API Gateway needs its own), all cookies and query strings, plus CloudFront's viewer-location headers, which the API reads for invite geo attribution. CloudFront removes a viewer's `x-real-ip` and only appends to `x-forwarded-for`, so the function deletes the viewer's `x-forwarded-for` and writes the address it saw into `x-campaign-viewer-ip`; the API believes that header only behind the stamp. It also writes the wallet host into `x-forwarded-host`, which the API matches against `BETTER_AUTH_URL` and the exact entries of `TRUSTED_ORIGINS`. `packages/launch-campaign-web/tests/cloudfront-function.test.ts` drives both function modes against the shared `lib/basicAuth.ts` and `lib/originTrust.ts` rules, so the edges cannot drift silently.

Every environment defaults all four hostnames, so an ordinary prod apply enables the site redirect, API, CDN and invite hosts and their certificates and records: `launch.zk.money`, `api.launch.zk.money`, `cdn.launch.zk.money`, `invite.zk.money`. Pass `-var <name>=""` to opt any of them out (`invite_domain` needs `site_domain`). Invite links default to `invite.staging.zk.money` on staging and `invite-aws.dev.zk.money` on dev; generated links follow the API's `INVITE_LINK_BASE_URL` (unset on dev and staging, so they use the path flavor and the invite host is reachable by hand only). The `.<env>.zk.money` `INVITE_COOKIE_DOMAIN` spans the invite host and the wallet host.

Sign-in is bound to `BETTER_AUTH_URL`: better-auth's SIWE plugin accepts only messages whose domain is that host, so the secret's value is the wallet origin and the client signs the host of `VITE_SITE_ORIGIN`. Sessions and the invite cookie carry `Path=/launch`; push subscriptions are per origin.

### Edge secrets (KeyValueStore)

This root's KVS serves the invite host; the redirect hosts read nothing. Both keys must exist before it serves anything useful: valid invite-host links answer `503` until `basic-auth` exists (while `basic_auth_required` holds) and until `origin-secret` exists. Neither enters Terraform state. The campaign's own edge is the wallet distribution: its KVS holds `basic-auth` for the wallet and the campaign alike, and `campaign-origin-secret`, the same value as `origin-secret` here, which stamps `/launch/api/*` and `/launch/invite/*` (`docs/deploy-runbook.md` §3.3; the prod-backed preview host takes the preview stamp under `origin-secret`).

`basic-auth` holds the full expected `Authorization` value. A header login is remembered: the `launch-campaign-frontend-<env>-viewer-response` function (default behavior of the invite distribution) sets a one-year `__Host-basic-auth` cookie holding a SHA-256 of that value, and the viewer-request function accepts it in place of the header. Rewriting the key revokes those cookies; with the key deleted and `basic_auth_required = false` the cookie is never read. All invite landing-page flavors follow the curtain until launch; only their static OG images stay public so preview crawlers can fetch them directly.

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

`origin-secret` holds the same value as `CAMPAIGN_ORIGIN_SECRET` in the API secret. The function stamps every API-bound request and returns 503 if its key is missing. API Gateway rejects missing/incorrect stamps before invoking the API; the application also rejects before DB-backed rate limiting. Only matching stamps authenticate forwarded viewer addresses. A rotation writes the new value here and as `campaign-origin-secret` in the wallet distributions' KVS (`iac/zkmoney-app`'s `web_wallet_auth_kvs_arn` output), on both tiers.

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

Build inputs are variables of the GitHub environment `launch-campaign-<env>`: the public `VITE_*` values the bundle reads. `VITE_SITE_ORIGIN` is the wallet's origin (`https://wallet.staging.zk.money`, `https://wallet.zk.money`) and must stay on the API's `BETTER_AUTH_URL` origin, because the sign-in message names its host; the campaign's own URL is that origin plus `/launch`. `VITE_WALLET_URL` is not set: hand-off links are root-relative on the shared origin. The workflow selects `VITE_PASSKEY_ENVIRONMENT` from its deployment target: staging uses RP `staging.zk.money`; production uses RP `auth.zk.money`. It ignores environment RP overrides and validates the built target before publication. See the [web passkey RP runbook](../../docs/account/web-passkey-rps.md) for deployment order. `campaign-frontend.yml` (called by `deploy-launch-campaign.yml` and `deploy-new-campaign.yml`) builds in that environment, asserts the origin is baked in, then publishes in the wallet tier's environment (`staging` / `production`, its `AWS_DEPLOY_ROLE_*`) with `scripts/publish-frontend.ts`: hashed assets first, the unhashed root next and `index.html` last, with the right content types and cache headers, into the `launch/` subtree of the wallet's bucket, then an invalidation of the wallet distribution's `/launch` paths. Bucket and distribution come from the wallet tier's SSM facts (`/obsidion/<env>/facts/web-wallet/*`), so nothing is pasted in, and an `index.html` built for another origin is refused. An operator runs the same two commands under the wallet tier's profile:

```shell
cd packages/launch-campaign-web
pnpm build:frontend staging              # exports launch-campaign-staging's VITE_ variables via gh, then pnpm build
pnpm publish:frontend staging            # AWS_PROFILE defaults to zkmoney-staging; --dry-run prints the plan
```

PR previews use the same publisher with `--preview wallet-pr-<number>`, into `previews/wallet-pr-<number>/launch/` of the wallet's bucket (`--prod-backed`: the prod-preview bucket, under its publish role). The untrusted CI workflow builds `dist/` from the PR head with public `LAUNCH_CAMPAIGN_PREVIEW_*` variables in the GitHub `Preview` environment; the trusted deploy workflow checks that those values match staging's `VITE_*` configuration, then publishes the artifact to the deterministic prefix and invalidates the preview distribution's `/launch` paths. Preview entrypoints are `no-store`, the daily `cleanup-previews.yml` job deletes wallet preview prefixes with no uploads in the last three days, and the wallet bucket's 14-day `previews/` lifecycle is a safety net.

Adding an environment: create the GitHub environment `launch-campaign-<env>` with its deployment-branch policy and set its `VITE_*` variables (`gh variable set ... --env launch-campaign-<env>`); the publish half needs the wallet tier's environment of the same target.

Canonical files are never deleted: older hashed assets keep serving viewers on a cached `index.html`, and with versioning on, restoring a previous `index.html` is a safe rollback. Only disposable preview prefixes expire or are removed.

### Backend configuration and smoke checks

Set the API secret's `BETTER_AUTH_URL` to the wallet origin, add `https://wallet-pr-*.staging.zk.money` to its `TRUSTED_ORIGINS` on staging (`https://wallet-pr-*.preview.zk.money` on prod), then recycle the API Lambda (`pnpm secrets:push <env>`). Better Auth rejects state-changing requests from an origin it does not list. Keep `BETTER_AUTH_URL` and `VITE_SITE_ORIGIN` on the canonical wallet origin; previews deliberately sign that canonical domain while CloudFront transports their same-origin API requests to staging.

```shell
SITE_URL="$(./iac/scripts/tf.sh staging launch-campaign output -raw site_url)"   # https://wallet.staging.zk.money/launch
INVITE_URL="$(./iac/scripts/tf.sh staging launch-campaign output -raw invite_url)"
curl -I -u user:pass "$SITE_URL"
curl -I -u user:pass "$SITE_URL/assets/<built-wasm-name>.wasm"
curl -sS -o /dev/null -w '%{http_code}\n' -u user:pass "$SITE_URL/api/auth/get-session"   # 200, not 503
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' "$INVITE_URL/"                  # 302 to the site
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' "https://launch.staging.zk.money/?ref=x"   # 301 to $SITE_URL/?ref=x
DEPLOYED_URL="$SITE_URL" DEPLOYED_BASIC_AUTH=user:pass pnpm --filter @obsidion/launch-campaign-web test
```

Verify `Content-Type: application/wasm`, compressed asset responses, sign-in from this host, Better Auth cookies, an invite visit through `$INVITE_URL/<code>` landing back on `$SITE_URL` with its country/city recorded, per-viewer `RateLimit-Remaining` (two browsers must not share a budget), passkey creation, eligibility proving, and Web Push before considering a DNS cutover.

### Retired hosting

Vercel served nothing of the campaign any more: `ci-vercel-pages.yml` builds only the desktop download project, and the `launch.dev.zk.money` dev slot went with the move to the wallet's origin (a campaign served alone has no wallet to hand off to). Left for the decommission of this root's front end, once the redirects have done their work: the `web_domain` / `web_vercel_target` record and its CAA comments, `site_aliases` / `site_certificate_arn`, the site bucket, the site and preview distributions with their certificates, and the `launch-campaign-ci-deploy-<env>` role. The API, RDS, SQS, the OG CDN, the invite host and the WAF stay.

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
