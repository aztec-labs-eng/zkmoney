# Staging tier deploy runbook

Staging is **production-shape, on testnet** — ECS/Fargate, ALB, RDS, EventBridge,
SQS, KMS, Lambdas, all on `eu-west-2`. If staging works, prod works. The
cloud-native shape is why staging does not reuse the dev tier's single-VM
compose path.

This runbook covers the steps **after** `deploy-backend-staging` has run
successfully — i.e. the per-service images are built and pushed to ECR, but the
rest of the stack isn't standing yet. For the bring-up that precedes this point
(Steps 0–4), see the recap below; the detailed work starts at **Step 5**.

> Region is `eu-west-2` everywhere **except** `deploy-contracts-staging`, which
> runs its OIDC session in `us-east-1` (see the gotcha in Step 6). KMS signing
> keys, RDS, ECS, SSM all live in `eu-west-2`.

## Where you are (Steps 0–4, already done)

| Step | What it did | How |
| ---- | ----------- | --- |
| 0 | tfstate bucket + `staging.zk.money` hosted zone exist; `staging` GitHub Environment created (required reviewers; OIDC trust keys on `environment:staging`). | manual / `bootstrap-tfstate.sh` |
| 1 | OIDC role + SSM secret shells (`/obsidion/staging/*` = `REPLACE`). `terraform output oidc_role_arn` → GH secret `AWS_DEPLOY_ROLE_STAGING`; registry bucket → GH var `OBSIDION_REGISTRY_BUCKET`. | `terraform apply -target=module.oidc -target=module.secrets` |
| 2 | Seeded every `/obsidion/staging/*` secret (fresh admin Fr key + L1 EOAs, dev-copied shared values, per-tier strings). Funded `L1_PRIVATE_KEY` (≥0.5 Sepolia ETH) and `DEPLOYER_PRIVATE_KEY` (≥0.05). | `iac/scripts/seed-staging-secrets.sh` |
| 3 | Created the ECR repo without instantiating any ECS service that would try to pull from it. | `terraform apply -target=module.ecr` |
| 4 | Built + pushed `fees`, `ens-gateway`, `email-registry`, `bridge-relayer` images as `<service>-<sha>` (ECR is **IMMUTABLE**). On a fresh tier the ECS-roll jobs skip with warnings because the services don't exist yet — that's still a green run. | `deploy-backend-staging` workflow |

**Note the `<sha>` from the Step 4 run summary** (the 8-char short commit) — you
need it in Step 5a. It's printed under "Built images (sha …)".

`DATABASE_URL` and `ens-gateway/RESOLVER_ADDRESS` are still `REPLACE` at this
point — that's expected. `validate-staging-secrets.sh` (the pre-roll gate inside
`deploy-backend-staging`) allow-lists both as "deferred"; they get populated in
Step 5c and Step 8b respectively.

---

## Step 5 — Stand up the rest of the stack

This is the big one: full `terraform apply` creates the ECS services, RDS, ALB,
SQS, KMS keys, bastion, and the Lambdas (pointed at the stub for now). It has
ordered sub-steps because the DB-backed services have no `DATABASE_URL` until
RDS is bootstrapped, and the fresh bridge-relayer KMS EOA needs Sepolia funding.

> **No BYOK.** Both signing keys (`bridge_relayer_l1_eoa`,
> `ens_gateway_signing_key`) use AWS-generated material (`byok = false` in
> `main.tf`) — they come up `Enabled` and signable straight out of the apply.
> No `PendingImport` window, no `bootstrap-staging-byok.sh`, no PEMs on disk.
> The trade-off: both are **fresh EOAs**, so the relayer key must be funded
> (5b) and the gateway signer is a new address (harmless — Step 8 bakes
> whatever address the key derives into the resolver constructor).

### 5a — Pin image tags, then apply

`main.tf` composes each image as `${ecr.url}:<service>-${var.<service>_image_tag}`,
so the tfvars value is the **bare SHA**, not `<service>-<sha>`. The
`terraform.tfvars.example` default of `"latest"` resolves to `:fees-latest` etc.
— a tag that doesn't exist in IMMUTABLE ECR — so it must be overridden.

```sh
cd iac/envs/staging
# in terraform.tfvars, set all four to the Step-4 short SHA (no service prefix):
#   fees_image_tag           = "<sha>"
#   ens_gateway_image_tag    = "<sha>"
#   bridge_relayer_image_tag = "<sha>"
#   email_registry_image_tag = "<sha>"
terraform apply
```

This brings up VPC, RDS, ECS cluster + services, ALB, SQS, the two KMS signing
keys (already `Enabled`), the bastion, and the paylink/mailgun Lambdas (still
pointed at `lambda-stub.zip`).

> **Services will crashloop here, and that's expected.** DB-backed services have
> no `DATABASE_URL` yet (5c), the relayer EOA is unfunded (5b), and the address
> registry isn't published until Step 6. Each ECS service has a
> `deployment_circuit_breaker`, so failed deployments auto-roll-back rather than
> wedge. You stabilize everything with the re-roll in 5d.

### 5b — Fund the bridge-relayer KMS EOA

The apply minted a fresh L1 EOA inside KMS. It can sign immediately, but it
has zero Sepolia ETH — fund it before expecting any sweep/withdraw/deposit to
land:

```sh
# derive the relayer's L1 address from the KMS key
node iac/scripts/kms-eoa-address.mjs \
  $(terraform -chdir=iac/envs/staging output -raw bridge_relayer_l1_eoa_key_arn)
# fund the printed address with Sepolia ETH (sweep gas; top up as it drains)
```

The ens-gateway signer needs **no** on-chain funding or registration — it only
signs CCIP-Read responses off-chain, and Step 8 bakes its derived address into
the `OffchainResolver` constructor at deploy time.

### 5c — Bootstrap per-service databases (writes `DATABASE_URL`)

RDS only exists after 5a. Run `rds-bootstrap.sh` from the bastion (the
`postgresql` provider isn't run through a tunnel — see `iac/scripts/README.md`).
It creates a database + LOGIN role per service and writes
`/obsidion/staging/<service>/DATABASE_URL` as a SecureString.

```sh
aws ssm start-session \
  --target $(terraform -chdir=iac/envs/staging output -raw bastion_instance_id)

# inside the session:
export TIER=staging
export AWS_REGION=eu-west-2
export RDS_MASTER_SECRET_ARN=$(terraform -chdir=iac/envs/staging output -raw rds_master_secret_arn)
export RDS_ENDPOINT=$(terraform -chdir=iac/envs/staging output -raw rds_endpoint)
export RDS_PORT=5432
bash /tmp/rds-bootstrap.sh   # (curl the script onto the bastion first)
```

Covers `ens-gateway`, `email-registry`, `bridge-relayer`. Idempotent;
passwords are generated only on first creation and never rotated by re-runs.

### 5d — Re-roll the DB-dependent services

The services booted in 5a before their secrets existed. Force a fresh deployment
now that `DATABASE_URL` is written:

```sh
CLUSTER=obsidion-staging-cluster
for svc in ens-gateway email-registry bridge-relayer; do
  aws ecs update-service --region eu-west-2 \
    --cluster "$CLUSTER" --service "obsidion-staging-$svc" \
    --force-new-deployment >/dev/null
done
# wait for steady state
for svc in ens-gateway email-registry bridge-relayer; do
  aws ecs wait services-stable --region eu-west-2 \
    --cluster "$CLUSTER" --services "obsidion-staging-$svc"
done
```

`fees` doesn't need a DB and will go healthy on its own once the registry is
published (Step 6). Don't chase its stability before then.

---

## Step 6 — Deploy contracts (`deploy-contracts-staging`)

Trigger from the GitHub Actions UI (`workflow_dispatch`):

- `version`: e.g. `0.9.0`
- `includes`: empty (deploys all)
- `dry_run`: false

The workflow installs Aztec + Foundry, compiles Noir, builds the SDK +
l1-bridge forge artifacts, runs `scripts/deploy.ts --network testnet --version
<version>`, then uploads `addresses/<version>.json` + `addresses/latest.json` to
the registry S3 bucket. The deployer pays L1 gas from
`/obsidion/staging/deploy/L1_PRIVATE_KEY` (funded in Step 2).

> **Region gotcha.** Unlike every other staging workflow, this one configures
> its OIDC session in `us-east-1` (`aws-region: us-east-1`), then reads SSM
> params and writes the S3 registry under that session. Confirm the staging SSM
> params and the `OBSIDION_REGISTRY_BUCKET` are reachable from `us-east-1`, or
> the `Fetch deploy parameters` step fails with an empty-parameter error. (If
> you hit this, it's a workflow-region mismatch, not a missing secret.)

> **Pin watching.** `AZTEC_VERSION` in the workflow YAML
> (`4.3.0-nightly.20260513`) must match the `@aztec/*` deps in `pnpm-lock.yaml`
> and `iac/scripts/deploy-host.sh`. Bumping requires a coordinated change across
> all three.

Smoke-verify the registry published:

```sh
ZONE=staging.zk.money
curl -fsS https://addresses.$ZONE/addresses/latest.json          # {"version":"0.9.0"}
curl -fsS https://addresses.$ZONE/addresses/0.9.0.json | jq 'keys'
```

Once the registry is live, the `fees` service (and any other registry reader)
goes healthy. Re-roll if it's still crashlooping from Step 5a:

```sh
aws ecs update-service --region eu-west-2 \
  --cluster obsidion-staging-cluster --service obsidion-staging-fees \
  --force-new-deployment >/dev/null
```

### Recovering from a partial contracts failure

If `deploy.ts` crashes after some contracts deployed but before
`process.exit(0)`, the registry is never published and a naive re-run redeploys
everything. Reconstruct `deployed-contracts.json` from the prior run's
`✅ … deployed at: 0x…` log lines, upload as `addresses/0.9.0.json` +
`addresses/latest.json`, then re-run — the script's idempotency picks up
existing contracts via the registry. (The admin account is detected
independently, via init-nullifier.)

---

## Step 7 — Deploy Lambda handlers (`deploy-lambdas-staging`)

The paylink + mailgun Lambdas were created by the Step 5a apply pointing at
`iac/scripts/lambda-stub.zip`, which returns the **wrong response shape**
(`{ batchItemFailures: [] }`, an SQS-batch shape) for the HTTP-API v2 paylink
endpoints. **Until this workflow overwrites the stub, `GET /paylink/{hash}` and
`POST /paylink/store` return malformed responses.**

Trigger from the GitHub Actions UI:

- `ref`: defaults to `alpha`
- `lambdas`: empty (rolls all three — `paylink-get`, `paylink-store`,
  `mailgun-deliver`)

Each Lambda is bundled with esbuild (`iac/scripts/build-lambdas.sh`), pushed via
`aws lambda update-function-code`, and waited on until `LastUpdateStatus`
leaves `InProgress`. The first-bring-up guard skips any function that
`terraform apply` hasn't created yet (shouldn't happen post-Step-5).

This step is independent of contracts/ENS — it can run any time after Step 5.

---

## Step 8 — Deploy L1 ENS resolver (`deploy-ens-staging`)

**One name registration per tier, zero inputs.** `deploy-sepolia.ts` checks
on-chain ownership before registering: a re-run with the **same**
`DEPLOYER_PRIVATE_KEY` skips registration ("Already own ... skipping") and
safely redeploys the resolver + re-points the subname — so partial-failure
recovery is just re-running. The real hazard is **rotating the deployer key
after registration**: the new key isn't the owner, the name isn't available,
and the script hard-errors. Recovery then requires the old key (from the
seed-script backup file) to transfer the ENS name to the new deployer.

### 8a — Preconditions

- **Step 6 must have completed** — `deploy-ens-staging` reads the L1
  `ObsidionTokenPortal` address from the published registry, so the portal must
  already be there.
- **The ens-gateway KMS signer must exist** (created `Enabled` by the Step 5a
  apply — AWS-generated material, no import step). The workflow derives the
  gateway-response signer address from
  `alias/obsidion-staging-ens-gateway-signer` via `kms-eoa-address.mjs` and
  bakes it into the `OffchainResolver` constructor. The OIDC role has
  `kms:GetPublicKey` only — `kms:Sign` stays on the runtime ens-gateway task
  role.

### 8b — Run the workflow (writes `RESOLVER_ADDRESS`)

Trigger `deploy-ens-staging` from the GitHub Actions UI. It:

1. Derives the KMS signer address (`GATEWAY_SIGNER_ADDRESS`).
2. Runs `deploy-sepolia.ts`: deploys `ObsidionStealthResolver` with
   `(signer, [https://ens-gateway.staging.zk.money/ccip/{sender}/{data}], 300)`,
   registers `zkmon-staging.eth` via ENS commit-reveal (Phase 2 polls the
   `latest` block timestamp until it crosses `commit_ts + minCommitmentAge` —
   wall-clock sleeping alone races Sepolia block production and reverts
   `CommitmentTooNew`), then creates `kz.zkmon-staging.eth` and `setResolver`s
   to the new resolver.
3. Uploads `sepolia-ens-deployment.json` as a workflow artifact.
4. Writes the resolver address to SSM at
   `/obsidion/staging/ens-gateway/RESOLVER_ADDRESS` (the last `REPLACE` falls
   here). The gateway reads this at container start; anything other than a
   0x-prefixed 42-char hex string is treated as unset.

The `DEPLOYER_PRIVATE_KEY` pays ENS rent + the resolver deploy (funded Step 2).

### 8c — Re-roll ens-gateway

The gateway only reads `RESOLVER_ADDRESS` at task start, so it must restart to
pick up the freshly-written value:

```sh
aws ecs update-service --region eu-west-2 \
  --cluster obsidion-staging-cluster --service obsidion-staging-ens-gateway \
  --force-new-deployment >/dev/null
aws ecs wait services-stable --region eu-west-2 \
  --cluster obsidion-staging-cluster --services obsidion-staging-ens-gateway
```

(Equivalently, re-run `deploy-backend-staging` with `services: ens-gateway` —
now that the service exists, its roll step won't skip.)

---

## Step 9 — Final smoke + seed state

### Smoke every public endpoint

```sh
ZONE=staging.zk.money
for sub in fees ens-gateway email-registry; do
  printf '%-26s' "$sub.$ZONE: "
  curl -fsS -o /dev/null -w '%{http_code}\n' "https://$sub.$ZONE/health" \
    || echo "(no /health — check the ECS service + CloudWatch)"
done

# Paylink API (HTTP-API v2 — must NOT return the stub shape after Step 7)
curl -fsS "$(terraform -chdir=iac/envs/staging output -raw paylink_api_endpoint)/paylink/health" || true
```

### ENS chain-of-trust spot check

```sh
# resolver should be non-zero on Sepolia
curl -fsS https://addresses.staging.zk.money/addresses/latest.json
# look at the deploy-ens-staging run summary for the OffchainResolver +
# Etherscan link, and confirm GATEWAY_SIGNER (KMS) matches kms-eoa-address.mjs
node iac/scripts/kms-eoa-address.mjs \
  $(terraform -chdir=iac/envs/staging output -raw ens_gateway_signing_key_arn)
```

### Seed initial state

- **JWK rotation.** The OIDC oracle keeps `OidcKeyRegistry` current with a
  change-gated probe/commit split. The `obsidion-staging-jwk-probe` Lambda
  (EventBridge `rate(5 minutes)`) discovers + fetches the Google **and**
  Apple JWKS and fires `email-registry-jwk-cron` (a one-shot ECS commit
  task, PasswordFPC-paid) via `ecs:RunTask` only when a key set changed;
  the commit task also runs daily as a safety net. The first commit
  publishes the initial sets; if paylink claims fail with "JWK not found,"
  check the probe Lambda logs and the commit task's CloudWatch logs
  (`output email_registry_jwk_cron_log_group`), and confirm the
  probe-liveness / commit-convergence alarms are not firing.
- **Mailgun DNS.** If you populated `/obsidion/staging/mailgun-deliver/*`
  (either `seed-staging-secrets.sh --copy-mailgun-from-dev` or by hand),
  confirm SPF/DKIM/MX for the sending domain are live and Mailgun reports the
  domain **verified**, or email delivery silently fails.

---

## Viewing logs

Every ECS service ships stdout/stderr to CloudWatch under `/ecs/obsidion-staging-<service>`.

```sh
aws logs tail /ecs/obsidion-staging-bridge-relayer --follow --region eu-west-2

# last 1h of errors across services
for svc in fees ens-gateway email-registry bridge-relayer; do
  aws logs tail "/ecs/obsidion-staging-$svc" --since 1h --region eu-west-2 \
    --format short 2>/dev/null | grep -iE "error|fatal" | sed "s/^/[$svc] /"
done
```

Worker/cron log groups are surfaced as Terraform outputs
(`email_registry_jwk_cron_log_group`, `ens_gateway_poller_log_group`,
`mailgun_consumer_log_group`).

---

## Rollback

### Contracts deployed badly

Republish a prior version as latest (registry bucket is in the GH var
`OBSIDION_REGISTRY_BUCKET`; distribution id in `service_cloudfront_distribution_ids`
or the address-registry output):

```sh
aws s3 cp \
  "s3://${OBSIDION_REGISTRY_BUCKET}/addresses/0.8.0.json" \
  "s3://${OBSIDION_REGISTRY_BUCKET}/addresses/latest.json" \
  --content-type application/json --cache-control "public,max-age=60"
aws cloudfront create-invalidation \
  --distribution-id "<address-registry-distribution-id>" \
  --paths "/addresses/latest.json"
```

Then re-roll readers (`fees`, and any service that caches the registry) with
`--force-new-deployment`.

### A service deploy went bad

Each ECS service has a `deployment_circuit_breaker` that auto-rolls-back a
failed deployment to the prior task-definition revision. To roll back manually,
re-point the service at an earlier revision:

```sh
aws ecs update-service --region eu-west-2 \
  --cluster obsidion-staging-cluster --service obsidion-staging-<svc> \
  --task-definition obsidion-staging-<svc>:<previous-revision>
```

### Bad Lambda code

`aws lambda update-function-code` with an earlier zip, or re-run
`deploy-lambdas-staging` against a known-good `ref`. Function *config* is
Terraform-managed; only code is rolled by the workflow.

### Verify funded L1 EOAs (the SSM raw keys used by contracts/ENS)

```sh
for k in L1_PRIVATE_KEY DEPLOYER_PRIVATE_KEY; do
  pk=$(aws ssm get-parameter --region eu-west-2 --with-decryption \
        --name /obsidion/staging/deploy/$k \
        --query Parameter.Value --output text)
  printf '%-22s %s\n' "$k:" "$(cast wallet address --private-key "$pk")"
done
```

The runtime bridge-relayer L1 signer is the **KMS** key, not these — derive its
address with `kms-eoa-address.mjs` against `bridge_relayer_l1_eoa_key_arn`.

---

## What you do not need to do

- **No host SSH, no `docker compose`.** Staging is ECS/Fargate; the only "box"
  is the bastion, reached via SSM Session Manager solely for `rds-bootstrap.sh`
  and ad-hoc `psql`.
- **No rotating `DEPLOYER_PRIVATE_KEY` after the ENS registration** — the
  deploy-ens ownership check keys on the deployer address; a new key can
  neither register (name taken) nor manage the name. Re-running
  `deploy-ens-staging` itself is safe with the same key (registration is
  skipped; resolver redeploys). To rotate anyway: transfer `zkmon-staging.eth`
  to the new deployer with the old key first.
- **No re-tagging `latest` in ECR** — the repo is IMMUTABLE; every deploy pushes
  a new `<service>-<sha>` tag and pins it in `terraform.tfvars`.
- **No BYOK key-material import.** Both KMS signing keys use AWS-generated
  material (`byok = false`) and are `Enabled` straight out of the apply —
  `bootstrap-staging-byok.sh` / `kms-import-material.sh` only apply if you
  deliberately flip `byok = true` (e.g. prod key escrow). The flip side: the
  fresh relayer EOA **does** need Sepolia funding (Step 5b).
