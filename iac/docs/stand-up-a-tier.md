---
title: Stand up a tier
---

# Stand up a tier

Bring up dev, staging or prod in an empty AWS account, end to end. You only do this once per account; day-to-day work is in the [operations cookbook](operations.md).

The order matters because each layer needs the one before it:

```mermaid
flowchart LR
  s1["1. State bucket"] --> s2["2. Account root<br/>zone, CI role"]
  s2 --> s3["3. GitHub environment"]
  s3 --> s4["4. Secrets"]
  s4 --> s5["5. App tier apply"]
  s5 --> s6["6. Databases"]
  s6 --> s7["7. Contracts, images,<br/>profile"]
  s7 --> s8["8. Wallet"]
  s8 --> s9["9. Smoke test"]
```

The launch campaign has its own root and runbook: [Launch campaign](launch-campaign.md). Bring the campaign up before the staging or prod app tier: the app tier's WAF looks up the campaign VPC's NAT gateway at plan time and fails without it.

## Per-tier values

| | dev | staging | prod |
| --- | --- | --- | --- |
| Account | `537528034684` | `482881544723` | `478111025638` |
| State bucket | `zkmoney-tfstate-dev` | `obsidion-tfstate-staging` | `obsidion-tfstate-prod` (account root: `obsidion-tfstate`) |
| GitHub environment | `dev` | `staging` | `production` |
| Role secret | `AWS_DEPLOY_ROLE_DEV` | `AWS_DEPLOY_ROLE_STAGING` | `AWS_DEPLOY_ROLE_PROD` |
| Profile id | `dev-v5` | `staging-v5` | `prod-v5` |
| Domain-owner key | Raw key in SSM | KMS | KMS |
| How the first deploys run | Dispatch from a branch | Dispatch | Release tag |

Set these for the rest of the page:

```sh
export ENV=staging AWS_PROFILE=zkmoney-staging AWS_REGION=eu-west-2
export ZONE=$([ "$ENV" = prod ] && echo zk.money || echo "$ENV.zk.money")
```

## 1. Create the state bucket

The state bucket cannot live in Terraform state, so a script creates it. It is idempotent.

```sh
iac/scripts/bootstrap-tfstate.sh <bucket> eu-west-2 --account <account-id>
```

## 2. Apply the account root

Follow the account README. It creates the hosted zone, DNSSEC (staging and prod) and the CI admin role.

- [`iac/accounts/dev`](../accounts/dev/README.md)
- [`iac/accounts/staging`](../accounts/staging/README.md)
- [`iac/accounts/prod`](../accounts/prod/README.md)

Then make the zone resolve:

- **staging and preview:** the NS records live in `iac/accounts/prod/dns.tf`. Update them from the staging root's outputs and apply prod.
- **dev:** the `dev` delegation is not in Terraform. Create the NS record in the `zk.money` zone by hand from the dev root's `name_servers` output.
- **prod:** apply `iac/accounts/prod` before the prod app tier. The app tier sends alarms to the Slack topics that root creates.

Check: `dig NS $ZONE +short` returns the new name servers.

## 3. Configure the GitHub environment

In the repository settings, create the environment from the table above and set:

| Kind | Name | Value |
| --- | --- | --- |
| Secret | role secret from the table | `admin_role_arn` (prod: `deploy_oidc_role_arn`) output of the account root |
| Variable | `MANIFEST_AZTEC_VERSION` | `v5` |
| Variable | `OXIDE_MANIFEST_URL`, `OXIDE_PORTAL` | The Oxide manifest entry this tier uses |
| Variable | `PAYLINK_DOMAIN` | The tier's paylink domain |
| Variable | `WEB_WALLET_NETWORK` | `testnet` or `mainnet` |
| Variable | `WEB_WALLET_CONFIG_PROFILE_URL` | `https://cdn.<zone>/profiles/v5/current.json` |
| Variable | `WEB_WALLET_CONFIG_EXPECTED_PROFILE_ID` | `<env>-v5` |
| Variable | `WEB_WALLET_ACCOUNT_SERVICE_URL` | `https://account.<zone>` |
| Variable | `WEB_WALLET_CAMPAIGN_URL` | `https://launch.<zone>` |
| Variable | `WEB_WALLET_ADMISSION_GATE` | `true` |
| Variable | `WEB_WALLET_GOOGLE_CLIENT_ID`, `WEB_WALLET_PREDICATE_VERIFICATION_HASH`, `WEB_WALLET_PREDICATE_CHAIN` | Tier values. Mainnet refuses to build without Predicate |
| Secret | `WEB_WALLET_NODE_URL`, `WEB_WALLET_NODE_API_KEY`, `WEB_WALLET_L1_RPC_URL` | Endpoints baked into the wallet build |

Set the environment's deployment branch policy: `dev` allows the branches you deploy from; `staging` allows `next`; `production` admits only protected `v*` tags. Prod releases also need the `release-production` environment with required reviewers and the deployer GitHub App's secrets, `DEPLOYER_APP_ID` and `DEPLOYER_APP_PRIVATE_KEY`. `Release Prod` uses that app to push the protected `v*` tag.

## 4. Seed the secrets

```sh
iac/scripts/seed-secrets.sh $ENV
```

The script walks [`iac/secrets/manifest.json`](../secrets/README.md): it generates keys and passwords, prompts for URLs and fees, and skips values already set. It writes a `0600` backup file of anything it generated; store that somewhere safe and delete it.

Then:

1. Fund the deploy L1 account. Its address is derived from `deploy/L1_PRIVATE_KEY`:

   ```sh
   cast wallet address --private-key "$(aws ssm get-parameter --region $AWS_REGION --with-decryption \
     --name /obsidion/$ENV/deploy/L1_PRIVATE_KEY --query Parameter.Value --output text)"
   ```

2. Run the deploy gate. `DATABASE_URL` is reported as deferred until step 6.

   ```sh
   TIER=$ENV iac/scripts/validate-secrets.sh
   ```

## 5. Apply the app tier

The ECS services read their running image back from ECS, which fails before any task definition exists. Turn that off for the first apply only:

```sh
iac/scripts/tf.sh $ENV zkmoney-app init
iac/scripts/tf.sh $ENV zkmoney-app apply \
  -var account_service_track_deployed_image=false \
  -var zkmoney_api_track_deployed_image=false \
  -var oidc_jwk_cron_track_deployed_image=false
```

On dev you can do this from CI instead: dispatch **Deploy zkMoney** with `target=dev`, only `infra` ticked, and `bootstrap_infra=true`.

This creates the VPC, RDS, ALB, ECS cluster and services, ECR, bastion, wallet host, config store, WAFs, alarms and the SSM facts. Expect the services to crash-loop: they have no image, database or profile yet. The circuit breaker keeps retrying; that is fine.

> [!NOTE]
> To keep a new prod tier undiscoverable before launch, add `-var publish_dns=false`. Services then answer only on their `*.cloudfront.net` names. Apply again without it at launch.

## 6. Create the service databases

RDS has one master login. `rds-bootstrap.sh` creates one database and login per service and writes each `DATABASE_URL` to SSM. Run it on the bastion.

```sh
iac/scripts/tf.sh $ENV zkmoney-app output -raw rds_master_secret_arn   # note these two
iac/scripts/tf.sh $ENV zkmoney-app output -raw rds_endpoint
aws ssm start-session --region $AWS_REGION \
  --target "$(iac/scripts/tf.sh $ENV zkmoney-app output -raw bastion_instance_id)"
```

Inside the session, copy the script over (the bastion has no checkout), then run it:

```sh
cat > /tmp/rds-bootstrap.sh     # paste iac/scripts/rds-bootstrap.sh, then Ctrl-D
export TIER=<env> AWS_REGION=eu-west-2 RDS_PORT=5432
export RDS_MASTER_SECRET_ARN=<from above> RDS_ENDPOINT=<from above>
bash /tmp/rds-bootstrap.sh
```

Run it on the bastion, not through a tunnel: it writes `RDS_ENDPOINT` into each `DATABASE_URL`. The script is idempotent and never rotates an existing password. Re-run `TIER=$ENV iac/scripts/validate-secrets.sh`; it should now pass.

## 7. Deploy contracts, images and the profile

Wire the account-service signer first:

- **staging, prod:** derive the KMS key's address and have the `Registry`'s domain owner authorize it. See [Verify the domain-owner address](services.md#verify-the-domain-owner-address).
- **dev:** the raw `OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY` must already be the `Registry`'s domain owner, and the Oxide manifest entry's `fpcBeneficiary` and `fpcBeneficiarySalt` must match the address derived from dev's `CLAIM_FPC_PASSWORD`. The deploy refuses a mismatch before sending any transaction. Ask Oxide for a dev-compatible manifest entry; the staging entry cannot be reused.

Then deploy everything except the wallet. This is the first profile for this tier, so tick `bootstrap_generation`:

| Tier | How |
| --- | --- |
| dev, staging | Dispatch **Deploy zkMoney** with `target=<env>`, `infra`, `contracts`, `backend` ticked, `web_wallet` unticked, `bootstrap_generation=true` |
| prod | From a workstation (below). A release cannot do it: the release always builds the wallet and never sets `bootstrap_generation` |

For prod, check out the commit you will release, then run the same layers with `deployctl`. It needs prod credentials, Docker, compiled contracts, and the `production` environment's Oxide and manifest variables:

```sh
pnpm i && pnpm build-contracts && pnpm codegen
export MANIFEST_AZTEC_VERSION=v5 PAYLINK_DOMAIN=<value> \
  OXIDE_MANIFEST_URL=<value> OXIDE_PORTAL=<value>     # same values as the production environment
AWS_PROFILE=zkmoney-prod scripts/deployctl all deploy --target prod --bootstrap-generation --promote
```

The run deploys the L2 contracts, builds and pushes the images, publishes the first profile, runs migrations and rolls the services. Watch for the services to turn healthy:

```sh
curl -fsS https://account.$ZONE/health && curl -fsS https://api.$ZONE/health
curl -fsS https://cdn.$ZONE/profiles/v5/current.json | jq '{profileId, current}'
```

If account-service still crash-loops, read its boot log ([Boot checks](services.md#boot-checks)).

## 8. Publish the wallet

The wallet build bakes in the live profile, so it must run after step 7.

1. Dispatch **Deploy zkMoney** with only `web_wallet` ticked. On prod, cut a release ([Delivery](../../docs/architecture/delivery.md#production-release)): it now finds the profile and deploys every layer, the wallet included.
2. Decide whether the wallet is public. With no `basic-auth` key in the KeyValueStore it is open. To gate it, [set a credential](operations.md#open-or-close-the-basic-auth-gate).
3. Register the wallet origin with the Google OAuth client (JavaScript origins and redirect URI).

Passkeys bind to the relying party for the tier (`auth.zk.money` on prod, `staging.zk.money` on staging). Follow the [passkey deployment order](../../docs/account/web-passkey-rps.md#deployment-order) before the first publish.

## 9. Smoke test

```sh
curl -sI https://wallet.$ZONE/ | grep -iE 'cross-origin-(opener|embedder)-policy'
curl -sI https://wallet.$ZONE/assets/sqlite3.wasm | grep -i content-type    # application/wasm
curl -sI https://wallet.$ZONE/assets/missing.wasm | head -1                 # 404, not index.html
aws logs tail /ecs/obsidion-$ENV-oidc-jwk-cron --region $AWS_REGION --since 2h
```

In a browser: `crossOriginIsolated` is `true`, onboarding completes, one proof runs, and an analytics event reaches zkmoney-api. The full checklist is in [Web wallet hosting](web-wallet-hosting.md#verify-a-publish).

## After bring-up

- Later applies need no `-var` overrides: CI owns the images from now on.
- Staging only: bring up the prod-backed preview host when you need it ([Web wallet hosting](web-wallet-hosting.md#prod-backed-preview-host)).
- Enable the cloud-console reader when the console team is ready ([zkmoney-app README](../zkmoney-app/README.md#cloud-console-reader)).
