---
title: Service runbooks
---

# Service runbooks

What each backend service needs to run, how to check it, and its service-specific controls. Generic tasks (logs, tunnels, re-rolls, rollbacks) are in the [operations cookbook](operations.md). The snippets assume the variables from [Before you start](operations.md#before-you-start).

| Service | Kind | Port | Database | Host |
| --- | --- | --- | --- | --- |
| [account-service](#account-service) | ECS service, FARGATE only | 5060 | `account_service` | `account.<zone>` |
| [zkmoney-api](#zkmoney-api) | ECS service | 5070 | `zkmoney_api` | `api.<zone>` |
| [ohttp-gateway](#ohttp-gateway) | ECS service, FARGATE only | 5080 | none | `gateway.<zone>` |

Every service boots the same way: load every SSM parameter under `/obsidion/<env>/<service>/` (shared values arrive there as mirrors) into the environment (`OBSIDION_SECRETS_SOURCE=aws`), fetch the config profile if they use one, and refuse to start if anything required is missing. A crash loop is almost always a missing secret or a profile mismatch, and the first lines of the log say which.

## account-service

Signs the EIP-712 `NameClaim` that lets an account claim a name on Oxide's `Registry`, plus the `SignedTerms` that set the registration fee and minimum deposit. Code: [`packages/backend/account-service`](../../packages/backend/account-service/README.md).

### Configuration

| Source | Values |
| --- | --- |
| Config profile (`CONFIG_PROFILE_URL`) | Chain id, `Registry`, `RegistrationController`, token and node URL, via the Oxide manifest the profile points at |
| Task environment (Terraform) | `NETWORK`, `CONFIG_EXPECTED_PROFILE_ID`, `ENABLED_SERVICES=domain`, domain-owner KMS key ARN, test mode `false` |
| SSM `account-service/` | `OXIDE_ACCOUNT_L1_RPC_URL` (paid RPC, wins over the profile's public one), registration schedule, rate-limit pepper, proxy and entitlement tokens, `DATABASE_URL` |

The domain-owner signer:

| Tier | Held as | Set by |
| --- | --- | --- |
| dev | Raw key in SSM `account-service/OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY` (`ALLOW_RAW_KEYS=true`) | `seed-secrets.sh dev` |
| staging, prod | KMS key `alias/obsidion-<env>-account-service-domain-owner` (AWS-generated, never leaves KMS) | Terraform |

> [!WARNING]
> The domain-owner key cannot be rotated without redeploying the `Registry` and migrating every claimed name. Treat it as a root key. On a suspected leak, [use FREEZE](#stop-all-signing-with-freeze) first.

### Boot checks

The service exits at boot unless all of these hold:

1. The profile at `CONFIG_PROFILE_URL` has id `CONFIG_EXPECTED_PROFILE_ID` on `NETWORK`, and its Oxide manifest has the same chain id.
2. The manifest has a non-zero `Registry`.
3. If the manifest has a `RegistrationController`, `ACCOUNT_REGISTRATION_FEE`, `ACCOUNT_REGISTRATION_MIN` and `ACCOUNT_REGISTRATION_EARNED_MIN` are set.
4. Every signed fee is at least the registration sweep fee (`ACCOUNT_REGISTRATION_SWEEP_FEE`, default `0.5e18`).

Check what it resolved after a roll:

```sh
aws logs tail /ecs/obsidion-$ENV-account-service --region $AWS_REGION --since 10m \
  --filter-pattern '"account-service.config.resolved"'
```

Compare `profileId`, `versionId` and `network` with the profile; `registry`, `registrationController` and `manifestGitSha` with the Oxide manifest; and `chainId` with both. `l1Rpc` is logged as host plus a digest, never the URL.

### Set the registration schedule

Amounts are in fee-token base units (18 decimals). Example values: $4.25 fee, $0.15 minimum, $0.15 reduced minimum.

```sh
iac/scripts/seed-secrets.sh $ENV --rotate account-service/ACCOUNT_REGISTRATION_FEE       # 4250000000000000000
iac/scripts/seed-secrets.sh $ENV --rotate account-service/ACCOUNT_REGISTRATION_MIN       # 150000000000000000
iac/scripts/seed-secrets.sh $ENV --rotate account-service/ACCOUNT_REGISTRATION_EARNED_MIN # 150000000000000000
```

Then check that every fee covers the registration row's sweep tip in the deployment's forwarding table. A lower fee makes every sweep revert, and the deposit can only be refunded. `FORWARDING_TABLE` and `FEE_TOKEN` come from the Oxide manifest entry the profile points at; intent `2` is registration.

```sh
cast call "$FORWARDING_TABLE" "rowFor(address,uint8)(address,address,uint128,uint128)" "$FEE_TOKEN" 2 --rpc-url "$RPC"
```

The last value is the sweep tip. It must equal `ACCOUNT_REGISTRATION_SWEEP_FEE` if you set it (otherwise `500000000000000000`) and be no more than any configured fee. Then [re-roll](operations.md#re-roll-a-service).

### Verify the domain-owner address

The `Registry` only accepts claims signed by its domain owner. After creating or replacing the KMS key, derive its address and compare it with the `Registry`'s domain owner:

```sh
node iac/scripts/kms-eoa-address.mjs "$(iac/scripts/tf.sh $ENV zkmoney-app output -raw domain_owner_alias)"
```

If it differs, the domain owner must authorize the new address on the `Registry` before the service can issue working claims. The contracts deploy also binds ClaimFPC to this key's public key; see [Replace the domain-owner key](#replace-the-domain-owner-key).

### Stop all signing with FREEZE

`FREEZE` makes every mutating route return 503 while `/health` and `/domain/info` keep answering. It is the fastest stop on a suspected key leak. It is a one-off SSM parameter, not in the manifest.

```sh
aws ssm put-parameter --region $AWS_REGION --type SecureString --overwrite \
  --name /obsidion/$ENV/account-service/FREEZE --value true
aws ecs update-service --region $AWS_REGION --cluster $CLUSTER \
  --service obsidion-$ENV-account-service --force-new-deployment >/dev/null
```

To lift it, delete the parameter and re-roll again. FREEZE stops registration for everyone; do not use it for a bad PR preview.

### Replace the domain-owner key

Only for a raw-key tier moving to KMS, or a key compromise. It changes the signing address.

1. In a reviewed PR, change the tier's branch of the `domain_owner_key_mode` ternary in `iac/zkmoney-app/environment.tf` to `"kms"` (it is not a `-var`; only dev is `"raw"` today). Applying it creates the key and passes its ARN to the task.
2. In the same window, delete the raw key parameter. The service refuses to boot with both a raw key and a KMS ARN:

   ```sh
   aws ssm delete-parameter --region $AWS_REGION \
     --name /obsidion/$ENV/account-service/OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY
   ```

3. Authorize the new address on the `Registry` ([Verify the domain-owner address](#verify-the-domain-owner-address)). Until then every new claim is rejected on-chain.
4. ClaimFPC pins the old public key. Rotate `deploy/CLAIM_FPC_PASSWORD` with `seed-secrets.sh --rotate` and run the contracts deploy, which deploys a fresh ClaimFPC bound to the new key.

### Test mode

`IS_TEST_MODE` turns off the credential gate and rate limits so any caller can claim any tag. It is for the sandbox and CI only. Every deployed tier pins it to `false` in the task definition, and the module refuses it on prod. Leave `WEB_WALLET_ACCOUNT_SERVICE_TEST_MODE` unset in GitHub environments: a test-mode wallet against a real tier gets 401 on every gated route.

## zkmoney-api

Stores analytics events, paylink events and error reports in Postgres, forwards events to PostHog when a key is set, and emails feedback through Mailgun. Code: [`packages/backend/zkmoney-api`](../../packages/backend/zkmoney-api).

| Route | Purpose |
| --- | --- |
| `POST /v1/usage/events` | Analytics events |
| `POST /v1/usage/paylink-events` | Paylink funnel events |
| `POST /v1/usage/error-reports` | Error reports: Postgres, or Sentry with `SENTRY_DSN` |
| `POST /v1/usage/feedback` | Feedback email |
| `GET /health` | 200 when Postgres answers |

Every ingest route needs `x-metrics-key`. Browsers never hold it: the wallet's `/svc/usage` proxy adds it.

### Secrets

| Key | Notes |
| --- | --- |
| `METRICS_KEY` | Ingest key. Mirrored to `web-wallet/ZKMONEY_METRICS_KEY` for the proxy; rotate both together |
| `ANALYTICS_PEPPER`, `ANALYTICS_PEPPER_VERSION` | Pepper for paylink join keys. The service refuses a value under 32 characters |
| `POSTHOG_PAYLINK_PEPPER` | Re-keys paylink ids sent to PostHog |
| `POSTHOG_STAGING_*` (dev, staging), `POSTHOG_PRODUCTION_*` (prod), `POSTHOG_HOST` | Optional. Without an API key, forwarding is off and Postgres is unaffected |
| `MAILGUN_API_KEY`, `MAILGUN_DOMAIN`, `FEEDBACK_EMAIL_TO` | Optional. Feedback sends from `feedback@<MAILGUN_DOMAIN>` |
| `SENTRY_DSN` | Optional. With it, error reports go to that Sentry project and not to Postgres. US-region DSN only (`…ingest.us.sentry.io`); the deploy gate stops any other, and the service refuses to start on it. See [Send error reports to Sentry](#send-error-reports-to-sentry) |

> [!WARNING]
> Rotating `ANALYTICS_PEPPER` breaks every in-flight created-to-claimed paylink join for the 30-day claim window. When you must rotate it, bump `ANALYTICS_PEPPER_VERSION` in the same change. Rotating `POSTHOG_PAYLINK_PEPPER` splits PostHog paylink funnels at the rotation.

### Give an analyst read access

Analysts read the reporting views, never the raw tables. Never share the service's own `DATABASE_URL`.

```sql
CREATE ROLE <analyst> LOGIN PASSWORD '<generated>';
GRANT CONNECT ON DATABASE zkmoney_api TO <analyst>;
GRANT zkmoney_reporting TO <analyst>;
```

Run it over a [database tunnel](operations.md#open-a-database-tunnel) as the RDS master user (the master secret's ARN is the `rds_master_secret_arn` output). `rds-bootstrap.sh` creates the `zkmoney_reporting` group.

### Smoke test

```sh
curl -fsS https://api.$ZONE/health
```

Then send an event through the wallet (`/svc/usage/events`) and check the stored `user_agent` is the browser's, not `Amazon CloudFront`.

### Send error reports to Sentry

With `SENTRY_DSN` set, zkmoney-api sends each error report to Sentry and writes no `error_reports` row. Without it, reports stay in Postgres. [Error reports](../../docs/analytics/dashboards.md#sentry) lists what a report holds when it reaches Sentry.

Set Sentry up once, as an owner of the organization:

1. Create the organization with **Data Storage Location** set to the United States. Sentry cannot change the location later. The organization's settings page shows it.
2. In **Organization Settings > Security & Privacy**, keep data scrubbing on, and turn on the setting that stops Sentry storing IP addresses. zkmoney-api already tells Sentry not to record an address, so this setting is a second guard.
3. In the same section, add the advanced data scrubbing rule `[Remove] [Anything] from [$user.geo.**]`. Sentry can derive a location from an address even when it does not store the address.
4. Turn off the organization's generative AI features, unless the team decides that Sentry may pass report text to them.
5. Create one project with the Browser JavaScript platform. Skip the SDK install steps: the wallet never starts Sentry's SDK and never contacts Sentry.
6. In **Project Settings > Client Keys (DSN)**, create one key for each tier and name it after the tier, so that one tier's key can be revoked alone. Each report names its environment, `staging` for dev and staging and `production` for prod, so one project serves every tier.
7. Add an alert that tells the team about a new issue in the `production` environment.

Sentry keeps an error for 30 days on the Developer plan and for 90 days on the Team and Business plans. The plan sets the period.

Then, for each tier:

1. Store the tier's DSN. It must read `https://<key>@o<org>.ingest.us.sentry.io/<project>`. This command sets or replaces this key and prompts for no other:

   ```sh
   iac/scripts/seed-secrets.sh $ENV --rotate zkmoney-api/SENTRY_DSN
   ```

2. Run the deploy gate. It fails on a DSN for any other host, and prints `error reports to Sentry` when the DSN passes:

   ```sh
   TIER=$ENV iac/scripts/validate-secrets.sh
   ```

3. [Re-roll](operations.md#re-roll-a-service) zkmoney-api. A deploy of the commit the tier already runs does not restart the service.
4. Send one report:

   ```sh
   KEY=$(aws ssm get-parameter --region $AWS_REGION --with-decryption \
     --name /obsidion/$ENV/zkmoney-api/METRICS_KEY --query Parameter.Value --output text)
   curl -sS -o /dev/null -w '%{http_code}\n' https://api.$ZONE/v1/usage/error-reports \
     -H "x-metrics-key: $KEY" -H 'content-type: application/json' \
     -d "{\"title\":\"Sentry check\",\"message\":\"Sentry check for $ENV\"}"
   ```

   `204` means the service took the report. Only the event in Sentry shows that Sentry received it: a service that has not loaded the key also answers `204`, and stores the report in Postgres. `502` means Sentry refused the report or did not answer within 5 seconds, and the service's log has `[error-reports] sentry refused a report` with the status, or `sentry unreachable`.

5. Open the event in Sentry whose message names this tier, and read its JSON. Its environment must be `production` for prod, and `staging` for dev and staging. It must hold no IP address, location, URL or user agent. If no such event arrives, the service has most likely not loaded the key: a `Sentry check` row in the tier's `error_reports` table confirms that, so check that the re-roll finished. Do this check for the first report of every new project or key: the repository's tests send reports to a stand-in, not to Sentry.

To go back to Postgres, delete the key and re-roll the service. Do not store an empty value: the deploy gate fails on one.

```sh
aws ssm delete-parameter --region $AWS_REGION --name /obsidion/$ENV/zkmoney-api/SENTRY_DSN
```

To replace a key, create the new one in Sentry, run step 1 with it, re-roll the service, and then revoke the old key in Sentry.

## oidc-jwk-cron

The scheduled backend is retired: it has no image recipe, ECS task, hourly schedule, or alarms. Source under `packages/backend/oidc-jwk-cron` remains for manual OIDC administration.

Apply the prod account root's Sentinel subscription removal before applying the app tier removal, so the subscription no longer refers to the cron log group. The app apply updates `backend/services` in SSM to exclude the cron; backend CI reads that fact. Apply this infrastructure change before running backend-only deployments from this source against an existing tier. Cron-scoped SSM secret copies and the old fingerprint state are not Terraform-owned and may be removed separately after retirement; the deploy gate no longer requires those mirrors.

## ohttp-gateway

The wallet's Oblivious HTTP gateway (RFC 9458). A relay posts each sealed request to `/gateway` or `/.well-known/ohttp-gateway`. The gateway opens it, sends it to an allow-listed target with the API keys the bundle does not carry, and seals the answer. No tier enables it yet (`enable_ohttp_gateway`).

### Configuration

| Variable | Source | Notes |
| --- | --- | --- |
| `KEY_SEED` | SSM, generated | 32 bytes of hex. Builds pin its key, so never `--rotate` it; see [OHTTP gateway keys](#ohttp-gateway-keys) |
| `KEY_SEED_NEXT` | SSM | Set only during a rotation (`openssl rand -hex 32`) |
| `TARGETS` | SSM | The JSON allow-list. Start from [`targets.example.json`](../../packages/backend/ohttp-gateway/targets.example.json) and set the tier's origins. A secret is a `{ "env": "NAME" }` reference to a variable below. A standard SSM parameter holds 4 KB |
| `AZTEC_NODE_API_KEY`, `L1_RPC_URL` | SSM | Mirrors of `deploy/AZTEC_NODE_API_KEY` and `common/L1_RPC_URL` |
| `PREDICATE_API_KEY` | SSM | Its own value, not a mirror of `web-wallet/PREDICATE_API_KEY` |
| `OPTIMISM_RPC_URL` | SSM | Alchemy's OP Mainnet URL, key in its path: `https://opt-mainnet.g.alchemy.com/v2/<key>` |
| `MEMORY_BUDGET_BYTES` | Terraform | Half of `ohttp_gateway_memory`. Default 256 MiB |
| `MAX_IN_FLIGHT`, `MAX_CONNECTIONS` | Defaults | 256 requests in flight, 1024 open connections |
| `PORT` | Terraform | 5080 |

The comments on `targetSchema` in [`src/config.ts`](../../packages/backend/ohttp-gateway/src/config.ts) say what each `TARGETS` field means. Keep the account-service POSTs `"enabled": false`: they are not idempotent and the gateway keeps no replay cache, so a relay could replay a claim.

The gateway refuses to boot unless `MEMORY_BUDGET_BYTES` holds four copies of every target's `concurrency` × padded `maxResponseBytes`, of 64 KiB per `MAX_IN_FLIGHT`, and of the largest padded request. Raising a cap, a concurrency or `MAX_IN_FLIGHT` may need more `ohttp_gateway_memory`.

Until the account-service POSTs are idempotent, `TARGETS` keeps them `"enabled": false`: the gateway keeps no replay cache, so a relay could replay a claim. Enable none of them before that lands. The GETs the account service limits per viewer (`/domain/available`, `/domain/invite`, `/domain/invite/status`) stay disabled too: every OHTTP user reaches it from the gateway's NAT, so they would share one budget ([rollout gates](#ohttp-rollout)).

The task holds requests and responses whole. The gateway refuses to boot unless every target's `concurrency` × padded `maxResponseBytes` × 4 fits in `MEMORY_BUDGET_BYTES` (half of `ohttp_gateway_memory`) with room for one largest request; a raise in a target's caps or concurrency may need more memory. Past the budget, or `MAX_IN_FLIGHT`, it answers 503 before reading the body.

### Logs and alarms

The gateway logs no single request. Each minute it writes one JSON line per target that had traffic (`event: ohttp.minute`): counts per status class and per outcome, rounded byte totals, and p50 and p95 latency. The tier alarms on each target's 4xx, 5xx and p95 latency, and on refused key ids and undecryptable requests.

When every wallet gets `ohttp.rejected`, the gateway usually lacks the key the build pins. Compare `GET https://gateway.$ZONE/ohttp-keys` with the pin.

### Canary

`ohttp-canary` (`enable_ohttp_canary`, needs the gateway and the config service) runs `canary.ts` from the gateway's image every five minutes, in its own security group with outbound HTTPS only. It reads the tier's live profile, takes the relay and key its wallets use, and sends a node batch, an L1 batch and `GET /domain/info` through relay and gateway to the profile's URLs. It holds no secret. It takes the gateway's image at each apply (the deployed one once `ohttp_gateway_track_deployed_image` is set), so a gateway roll reaches it at the next apply. Each run prints one `ohttp.canary` line: `ok`, `relay`, and per check `ok` or a reason.

Alarms: `ohttp-canary-failed` (critical, two of the last three runs failed) and `ohttp-canary-silent` (warning, no passing run in twenty minutes, so it also catches a task that never starts). Enabling the canary trips `ohttp-canary-silent` once, until the first run passes a few minutes later.

A relay forwards the gateway's own status, so a `relay<status>` is often ours. Never move users to the stand-in for a gateway-side failure: the stand-in reaches the same gateway, and it costs them privacy.

| Reason | Usually | Check first |
| --- | --- | --- |
| `relay400` | The gateway refused the key id or could not open the request: a pin without the gateway's current key | `ohttp-gateway-keyRejected` and `-undecryptable`; compare `/ohttp-keys` with the pin ([keys](#ohttp-gateway-keys)) |
| `relay403` | The gateway's WAF in block mode, refusing the relay's egress | WAF blocks; the relay's ranges in `ohttp_gateway_relay_egress_cidrs` |
| `relay503` | The gateway is past its memory budget or `MAX_IN_FLIGHT` | The gateway's `overloaded` outcome and task count |
| `relay411`, `relay413`, `relay415` | The relay changed the request, or the gateway's caps are too low | The gateway's `lengthRequired`, `tooLarge`, `unsupportedMedia` outcomes |
| `relayUnreachable`, other `relay<status>`, `invalidResponse` | The relay, if the gateway is healthy | ALB 5xx and the gateway's tasks; if both are healthy, the vendor. Only then consider the [emergency path](#ohttp-emergency-path) |
| `timeout` | A target slower than its gateway timeout, or a stalled relay | The per-target p95 alarms, then the gateway's tasks |
| `status403` | `TARGETS` refused the route, or the profile names a URL `TARGETS` lacks | `TARGETS` and the profile's URLs |
| `status<other>`, `rpcError`, `malformed` | The target itself | The per-target alarms |
| `plan` | The profile, or its pin, cannot be read | The config service and the profile |

## OHTTP gateway keys

A wallet build pins its OHTTP gateway, keys and relays: `vite build` bakes `packages/config-client/ohttp/<profileId>.json`, which holds the gateway origin, its `application/ohttp-keys` list (base64) and the relays. One relay is the primary, run by a third party. Any others are stand-ins we run, marked `independent: false`. A profile with no pin file sends every request direct. No profile has one yet.

The live profile can only pick one of the build's stand-ins by name. To pick one, commit its name to `packages/backend/config-service/ohttp/<profileId>.relay` and deploy. Delete the file and deploy to return to the primary. The wallet shows privacy as degraded on a stand-in, because we see client IP addresses there.

A build uses the first usable key in its pin and never refetches keys. A gateway without that key answers 4xx, which the wallet shows as `ohttp.rejected` until the user updates. To rotate:

1. Set `KEY_SEED_NEXT`, re-roll, and check that `GET /ohttp-keys` serves both keys.
2. Put the new key first in the pin and release.
3. Once the oldest supported Desktop build that pins the old key is retired, copy `KEY_SEED_NEXT` into `KEY_SEED`, delete `KEY_SEED_NEXT`, and re-roll. A key id is derived from its seed, so the promoted key keeps its id.

A relay or gateway URL moves the same way: change the pin, release, and keep the old URL serving until the builds that pin it are retired. A pinned build also takes the node, L1 RPC and account-service URLs from the profile it baked, so changing one of those is a release too.

## OHTTP rollout

No tier runs the gateway yet. A tier moves to OHTTP in three steps, each only after the one before passes for a few days with the canary green:

1. **dev, on the stand-in relay.** Turn on the stand-in, enable the gateway and the canary, commit dev's pin (the vendor relay as primary, the stand-in beside it) and pick the stand-in (`<profileId>.relay`). Settings shows degraded, as it should: we run that relay.
2. **staging, on the vendor relay.** Once the vendor forwards to `gateway.<zone>` and has answered the caps, timeout and CORS questions in writing, commit staging's pin with the vendor relay as primary, put the vendor's egress ranges and the stand-in's `egress_ip` in `ohttp_gateway_relay_egress_cidrs`, then turn `ohttp_gateway_waf_count_mode` off. Enable the canary with no relay override.
3. **prod.** Only when every gate below is closed, the account service's included: `TARGETS` enables its per-viewer GETs again. Commit prod's pin and ship it as a release, web and Desktop together.

A pinned build fails its bake when it sets `VITE_NODE_API_KEY` or `VITE_PREDICATE_API_KEY`, which the gateway injects, or a `VITE_NODE_URL` or `VITE_L1_RPC_URL` other than the profile's own: every `VITE_` value ships in the bundle, and a keyed upstream URL belongs in the gateway's `L1_RPC_URL`. Before a tier's pin lands, delete or change in that GitHub environment:

- `WEB_WALLET_NODE_API_KEY`, read by `deploy-new-version.yml`, `release-web-wallet-desktop.yml` and the public `release-desktop.yml`, and `WEB_WALLET_PREVIEW_NODE_API_KEY`, read by `ci-web-wallet-preview.yml`;
- `WEB_WALLET_NODE_URL`, `WEB_WALLET_L1_RPC_URL` and `WEB_WALLET_PREVIEW_L1_RPC_URL`: unset, or the profile's URL.

`WEB_WALLET_V5_ARCHIVE_NODE_API_KEY` (and the preview's) must be a key scoped to the v5 archive node alone, never the default node's key: the archive node is dialed directly, so its key ships in the bundle. Ask Aztec for one. Without it, a pinned build reaches a keyed archive node with no key, so v5 balance reads and v5 refunds fail on that build. The `/svc/predicate` proxy route and `web-wallet/PREDICATE_API_KEY` stay while any tier builds without a pin.

### Downstream per-IP gates

Through the gateway, every OHTTP user reaches each target from the tier's NAT addresses (one in dev and staging, one per AZ in prod). Each control below that counts or places by IP must change before prod, or every user shares one budget and one location. None of these is changed by the OHTTP stack.

| Downstream | Who runs it | Per-IP control today | Before prod |
| --- | --- | --- | --- |
| Aztec node API gateway | Aztec | Per key (`x-api-key` usage plan); any per-IP WAF rule is not in this repo | Ask Aztec for its per-IP rules and raise or allow-list the gateway's NAT addresses. The key's own budget is unchanged: every user already shared the bundle's key |
| Account service, CloudFront and WAF (`waf.tf`, `waf-managed`) | Us | `backend_waf_rate_limit_per_5min` (5000 per IP) and geo blocking (`backend_geo_enforce`, enforced on prod). The tier's NAT is in `tier_egress`, which `AllowTrustedProxies` allows at priority 0, so the gateway skips both | A compliance decision: under OHTTP the account service cannot see a viewer's location, and the gateway's NAT already skips geo blocking. Decide where geo policy applies (the web wallet's own edge still geo-blocks the bundle; Desktop does not load it there), and whether the gateway stays trusted |
| Account service, application limiters (`gating/rateLimiting.ts`) | Us | Per viewer IP behind `trust proxy 2`: availability 60 a minute, onboarding 100 requests and 3 names per 10 minutes, draws 10, invites 20/10/40, past-user 10 | Charge another key than the IP for OHTTP traffic (an account-service change). Until then `TARGETS` keeps `/domain/available`, `/domain/invite` and `/domain/invite/status` disabled, with the POSTs. A disabled route answers a bare 403 that the wallet does not report: signup is closed, Home shows no invite code, sign-in says a tag waiting for its deposit does not exist rather than reserved, contact search loses its reserved hint, and tag typing reads unknown |
| L1 RPC (Alchemy) | Alchemy | Per app (compute units a second); an app allowlist by domain or IP, if set, is in Alchemy's dashboard | Use a gateway-only app whose allowlist holds the NAT addresses, not the wallet origin: the gateway sends no `Origin`. Budget alert on it |
| Predicate | Predicate | Per key. Today the `/svc/predicate` Lambda already calls it from AWS addresses | Confirm with Predicate that the gateway's NAT addresses are allowed and the key's rate fits all users. Budget alert |
| Oxide deposit-address resolver | Oxide | CloudFront WAF `ip-rate`, `waf_ip_rate_limit` (default 1000 per IP per 5 minutes), and a global API stage throttle (`apiRateLimit` 5, `apiBurstLimit` 50 on `v6-prod`) | Ask Oxide to exempt or raise the gateway's NAT addresses in `ip-rate`; the global throttle is unchanged |

## Add a backend service

A new container service touches the package, the image recipe, Terraform, secrets and possibly the database. Use account-service and zkmoney-api as templates.

1. **Package.** Create `packages/backend/<name>` with a `GET /health` route. Load secrets with `@obsidion/service-runtime/secrets` (`OBSIDION_SECRETS_SOURCE=aws`). Follow [package graph rules](../../docs/conventions/package-graph.md).
2. **Image.** Add an entry to [`packages/backend/images.json`](../../packages/backend/images.json): `dir`, `entry`, `kind` (`service` or `scheduled`), `maxBytes`, and `migrations` plus `migrationsDir` if it has a database.
3. **Terraform.** In `iac/modules/app-tier/`:
   - Add `<name>.tf` using `../lib/ecs-service` (HTTP) or `../lib/eventbridge-cron-task` (scheduled). Pick an unused listener rule priority.
   - For a public HTTP service, add a `../lib/cloudfront-origin` distribution with `web_acl_arn = module.waf_cloudfront.web_acl_arn`, list every header the service reads in `forward_headers`, and add a Route 53 record gated by `publish_dns`.
   - Add the service to `local.secret_services` in `main.tf` and to the `backend_services` output in `outputs.tf`. CI builds and rolls exactly that list.
   - Add an enable flag in `variables.tf`, set it in `iac/zkmoney-app/environment.tf`, and add alarms in `observability.tf`.
   - Add `<name>_image_tag` and `<name>_track_deployed_image` variables in `iac/zkmoney-app/variables.tf` and pass them through, like `zkmoney_api_*`.
4. **Secrets.** Add entries to [`iac/secrets/manifest.json`](../secrets/README.md), then run `iac/scripts/seed-secrets.sh <env>` for each tier.
5. **Database.** Add `"<name>:<db_name>"` to `SERVICES` in `iac/scripts/rds-bootstrap.sh` and run it from the bastion ([Stand up a tier](stand-up-a-tier.md#6-create-the-service-databases)).
6. **First deploy.** The task family does not exist yet, so the image lookup fails on the first apply. Build the image first, then apply once with the tag pinned and tracking off, then deploy normally:

   ```sh
   pnpm deployctl backend prepare --target $ENV --services <name>
   iac/scripts/tf.sh $ENV zkmoney-app apply \
     -var '<name_underscored>_image_tag=<full git sha>' \
     -var '<name_underscored>_track_deployed_image=false'
   ```

   Later applies use the default `track_deployed_image = true`.
