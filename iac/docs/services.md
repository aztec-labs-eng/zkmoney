---
title: Service runbooks
---

# Service runbooks

What each backend service needs to run, how to check it, and its service-specific controls. Generic tasks (logs, tunnels, re-rolls, rollbacks) are in the [operations cookbook](operations.md). The snippets assume the variables from [Before you start](operations.md#before-you-start).

| Service | Kind | Port | Database | Host |
| --- | --- | --- | --- | --- |
| [account-service](#account-service) | ECS service, FARGATE only | 5060 | `account_service` | `account.<zone>` |
| [zkmoney-api](#zkmoney-api) | ECS service | 5070 | `zkmoney_api` | `api.<zone>` |
| [oidc-jwk-cron](#oidc-jwk-cron) | ECS task, hourly | none | none | none |

All three boot the same way: load every SSM parameter under `/obsidion/<env>/common/` and `/obsidion/<env>/<service>/` into the environment (`OBSIDION_SECRETS_SOURCE=aws`), fetch the config profile if they use one, and refuse to start if anything required is missing. A crash loop is almost always a missing secret or a profile mismatch, and the first lines of the log say which.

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

Amounts are in fee-token base units (18 decimals). The tag is free: the fee is the sweep fee alone ($0.50) and both minimums are $0.50, so a deposit clears at $1.00 against the wallets' $2 ask.

```sh
iac/scripts/seed-secrets.sh $ENV --rotate account-service/ACCOUNT_REGISTRATION_FEE       # 500000000000000000
iac/scripts/seed-secrets.sh $ENV --rotate account-service/ACCOUNT_REGISTRATION_MIN       # 500000000000000000
iac/scripts/seed-secrets.sh $ENV --rotate account-service/ACCOUNT_REGISTRATION_EARNED_MIN # 500000000000000000
```

Then check that every fee covers the deployed registration SIPA's `depositFee()`. A lower fee makes every sweep revert, and the deposit can only be refunded. `SIPA_FACTORY` and `POOL` come from the Oxide manifest entry the profile points at; intent `2` is registration.

```sh
IMPL=$(cast call "$SIPA_FACTORY" "implementationFor(address,uint8)(address)" "$POOL" 2 --rpc-url "$RPC")
cast call "$IMPL" "depositFee()(uint256)" --rpc-url "$RPC"
```

The result must equal `ACCOUNT_REGISTRATION_SWEEP_FEE` if you set it (otherwise `500000000000000000`) and be no more than any configured fee. Then [re-roll](operations.md#re-roll-a-service).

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
| `POST /v1/usage/error-reports` | Error reports, Postgres only |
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

Then send an event through the wallet (`/svc/usage/events`) and check the stored `user_agent` is the browser's, not `Amazon CloudFront`. The cloud console's read access to error reports is set up separately: [cloud-console reader](../zkmoney-app/README.md#cloud-console-reader).

## oidc-jwk-cron

Keeps the on-chain `OidcKeyRegistry` stocked with Google's and Apple's current signing keys, so email paylinks can verify a sign-in. It is a one-shot ECS task that EventBridge Scheduler starts every hour on the hour (`cron(0 * * * ? *)`, UTC). See the [JWK refresh flow](../../docs/architecture/runtime-flows.md#jwk-refresh).

| Needs | Where |
| --- | --- |
| Registry address and node URL | Config profile |
| `ADMIN_SECRET_KEY`, `FPC_PASSWORD`, `AZTEC_NODE_API_KEY` | SSM `oidc-jwk-cron/`, mirrored from `deploy/` by `seed-secrets.sh` |
| Last-written key fingerprints | SSM `/obsidion/<env>/state/oidc-jwk-cron/jwks` (the task writes it) |
| Fee payment | The PasswordFPC must stay funded |

Check it is running:

```sh
aws logs tail /ecs/obsidion-$ENV-oidc-jwk-cron --region $AWS_REGION --since 3h
aws scheduler get-schedule --region $AWS_REGION --name obsidion-$ENV-oidc-jwk-cron --query State
```

The alarm `obsidion-<env>-oidc-jwk-sync-stale` fires after three hours without a successful run. If paylink claims fail with "JWK not found", read the task log first.

Run it now instead of waiting for the hour:

```sh
NET=$(aws scheduler get-schedule --region $AWS_REGION --name obsidion-$ENV-oidc-jwk-cron \
  --query 'Target.EcsParameters.NetworkConfiguration.awsvpcConfiguration' --output json \
  | jq -c '{awsvpcConfiguration: {subnets: .Subnets, securityGroups: .SecurityGroups, assignPublicIp: .AssignPublicIp}}')
aws ecs run-task --region $AWS_REGION --cluster $CLUSTER --launch-type FARGATE \
  --task-definition obsidion-$ENV-oidc-jwk-cron --network-configuration "$NET"
```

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
   scripts/deployctl backend deploy --target $ENV --services <name> --build-only
   iac/scripts/tf.sh $ENV zkmoney-app apply \
     -var '<name_underscored>_image_tag=<full git sha>' \
     -var '<name_underscored>_track_deployed_image=false'
   ```

   Later applies use the default `track_deployed_image = true`.
