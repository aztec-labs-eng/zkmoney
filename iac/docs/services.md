---
title: Service runbooks
---

# Service runbooks

What each backend service needs to run, how to check it, and its service-specific controls. Generic tasks (logs, tunnels, re-rolls, rollbacks) are in the [operations cookbook](operations.md). The snippets assume the variables from [Before you start](operations.md#before-you-start).

| Service | Kind | Port | Database | Host |
| --- | --- | --- | --- | --- |
| [account-service](#account-service) | ECS service, FARGATE only | 5060 | `account_service` | `account.<zone>` |
| [zkmoney-api](#zkmoney-api) | ECS service | 5070 | `zkmoney_api` | `api.<zone>` |

Both services boot the same way: load every SSM parameter under `/obsidion/<env>/common/` and `/obsidion/<env>/<service>/` into the environment (`OBSIDION_SECRETS_SOURCE=aws`), fetch the config profile if they use one, and refuse to start if anything required is missing. A crash loop is almost always a missing secret or a profile mismatch, and the first lines of the log say which.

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

The last value is the sweep tip. It is `0` on a deployment whose sweeps aztec-relay pays for, and it must be no more than any configured fee. Leave `ACCOUNT_REGISTRATION_SWEEP_FEE` at its default, `500000000000000000`: the wallet shows that part of each fee as network funding and the rest as the tag's price. Then [re-roll](operations.md#re-roll-a-service).

### Cap the open deposit receipts

A sign-up pays nothing until its deposit is swept, and requesting that sweep can lock up to 1,000 AZTEC of the relay balance that all users share. The ClaimFPC therefore pays for it only with a deposit receipt from this service, which signs one once the sweep runs on L1. A depositor can still take the deposit back, so the service also caps how many receipts are open:

| Variable | Default | Meaning |
| --- | --- | --- |
| `ACCOUNT_DEPOSIT_RECEIPT_LIMIT` | `20` | Receipts that may be open at once |
| `ACCOUNT_DEPOSIT_RECEIPT_HOLD_SECONDS` | `172800` | How long after it expires an open receipt still counts, by when what it locked must be refunded |

A receipt closes when its name registers. Each further receipt of a name waits longer, so one deposit takes at most 6 places. At the cap, `POST /domain/deposit-receipt` answers 503 with the reason `receipts_full`, and the deposits of new sign-ups wait at their address. List what holds the places over a [database tunnel](operations.md#open-a-database-tunnel):

```sql
SELECT encode(name_hash, 'hex') AS name, created_at, to_timestamp(valid_until) AS expires
  FROM deposit_receipts
 WHERE NOT landed AND valid_until > EXTRACT(EPOCH FROM now()) - 172800 -- the hold
 ORDER BY created_at;
```

Rows of the last few minutes are sign-ups on their way. Rows that stay for hours are sweeps that never ran, of fake sign-ups or of real ones while no relayer was up. After a long outage they can hold every place for two days. To let sign-ups through at once, raise the limit, but keep the relay balance well above the limit times 1,000 AZTEC. Or [refund their requests](../../internal-docs/oxide-periphery/fpc-funding.md#upkeep) and lower the hold. The service reads both at boot, so [re-roll](operations.md#re-roll-a-service) it after a change:

```sh
iac/scripts/seed-secrets.sh $ENV --rotate account-service/ACCOUNT_DEPOSIT_RECEIPT_LIMIT # 40
```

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
4. The ClaimFPC's address commits to the old public key. Put the new one (`kms-eoa-address.mjs --public-key`) in `domainOwnerPubKey` of the tier's ClaimFPC seeds (`packages/tooling/l1-deployer/environments/deployments/seeds/<environment>/claim-fpcs/`, and `claimFpc` in its fees seed), run the periphery root deploy, which deploys the funders of the new address, and then the contracts deploy, which deploys a ClaimFPC bound to the new key.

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
| `GET /v1/app/minimum-version` | The mobile app's oldest build that may still run, per platform. See [Set the mobile app's minimum version](#set-the-mobile-apps-minimum-version) |
| `POST /v1/waitlist` | marketing-web's waitlist pages: one row per email in `waitlist_signups`, holding every list and interest it joined. Public, like the minimum version, with a WAF limit of 20 posts per IP every 5 minutes |
| `GET /health` | 200 when Postgres answers |

Every ingest route needs `x-metrics-key`. Browsers never hold it: the wallet's `/svc/usage` proxy adds it. The minimum version and the waitlist are public and need no key: the app reads the minimum version from `api.<zone>` directly, and the waitlist pages post there from the browser.

### Secrets

| Key | Notes |
| --- | --- |
| `METRICS_KEY` | Ingest key. Mirrored to `web-wallet/ZKMONEY_METRICS_KEY` for the proxy; rotate both together |
| `ANALYTICS_PEPPER`, `ANALYTICS_PEPPER_VERSION` | Pepper for paylink join keys. The service refuses a value under 32 characters |
| `POSTHOG_PAYLINK_PEPPER` | Re-keys paylink ids sent to PostHog |
| `POSTHOG_STAGING_*` (dev, staging), `POSTHOG_PRODUCTION_*` (prod), `POSTHOG_HOST` | Optional. Without an API key, forwarding is off and Postgres is unaffected |
| `MAILGUN_API_KEY`, `MAILGUN_DOMAIN`, `FEEDBACK_EMAIL_TO` | Optional. Feedback sends from `feedback@<MAILGUN_DOMAIN>` |
| `SENTRY_DSN` | Optional. With it, error reports go to that Sentry project and not to Postgres. US-region DSN only (`…ingest.us.sentry.io`); the deploy gate stops any other, and the service refuses to start on it. See [Send error reports to Sentry](#send-error-reports-to-sentry) |
| `APP_MINIMUM_VERSION_IOS`, `APP_MINIMUM_VERSION_ANDROID` | Optional. The mobile app's oldest build that may still run on each platform. See [Set the mobile app's minimum version](#set-the-mobile-apps-minimum-version) |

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

### Set the mobile app's minimum version

A phone whose app is older than its platform's minimum shows an Update screen with one button, which opens the app's store page, and nothing else. The staging app runs on dev and reads dev's minimum, and the production app reads prod's. With no minimum, or one the service can't read, every build runs, and so does every phone that can't reach the service.

1. Name the oldest build that may still run, in the form the app reports its version: `<version>+<build>`. Error reports and analytics events carry it as `app_version`. iOS numbers its builds by the UTC minute they were made, such as `0.0.1+202612031200`. Android numbers them by the minutes since 1970, such as `0.0.1+29409840`. A bare version, such as `1.2.0`, stops every build of an older version, whatever its build number.
2. Set it for each platform that needs one:

   ```sh
   aws ssm put-parameter --overwrite --type SecureString \
     --name /obsidion/$ENV/zkmoney-api/APP_MINIMUM_VERSION_IOS --value 0.0.1+202612031200
   ```

3. [Re-roll zkmoney-api](operations.md#re-roll-a-service). The service reads the value when it starts.
4. Check what phones get. A platform shows `null` when its key is unset or unreadable, and the service's log names an unreadable key:

   ```sh
   curl -fsS https://api.$ZONE/v1/app/minimum-version
   ```

To lift a minimum, delete its key (`aws ssm delete-parameter --name /obsidion/$ENV/zkmoney-api/APP_MINIMUM_VERSION_IOS`) and re-roll. Don't set an empty value: the deploy gate fails on one.

> [!WARNING]
> A minimum above the newest build in the store blocks every phone on that platform, with no way forward. Check the store's current build first. A phone that is already blocked lets the person in again once a check finds the minimum lowered.

### Send error reports to Sentry

With `SENTRY_DSN` set, zkmoney-api sends each error report to Sentry and writes no `error_reports` row. Without it, reports stay in Postgres. [Error reports](../../internal-docs/analytics/dashboards.md#sentry) lists what a report holds when it reaches Sentry.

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

## OIDC JWK cron (deleted)

The scheduled backend was deleted with the email paylink removal; its source is in git history. It has no package, image recipe, ECS task, hourly schedule, or alarms.

Apply the prod account root's Sentinel subscription removal before applying the app tier removal, so the subscription no longer refers to the cron log group. The app apply updates `backend/services` in SSM to exclude the cron; backend CI reads that fact. Apply this infrastructure change before running backend-only deployments from this source against an existing tier. Cron-scoped SSM secret copies and the old fingerprint state are not Terraform-owned and may be removed separately after retirement; the deploy gate no longer requires those mirrors.

## Add a backend service

A new container service touches the package, the image recipe, Terraform, secrets and possibly the database. Use account-service and zkmoney-api as templates.

1. **Package.** Create `packages/backend/<name>` with a `GET /health` route. Load secrets with `@obsidion/service-runtime/secrets` (`OBSIDION_SECRETS_SOURCE=aws`). Follow [package graph rules](../../internal-docs/conventions/package-graph.md).
2. **Image.** Add an entry to [`packages/backend/images.json`](../../packages/backend/images.json): `dir`, `entry`, `kind` (`service` or `scheduled`), `maxBytes`, and `migrations` plus `migrationsDir` if it has a database.
3. **Terraform.** In `iac/modules/app-tier/`:
   - Add `<name>.tf` using `../lib/ecs-service`. Pick an unused listener rule priority.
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
