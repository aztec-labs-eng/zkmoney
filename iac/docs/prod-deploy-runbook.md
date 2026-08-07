---
title: Prod tier deploy runbook
---

# Prod tier deploy runbook

Bring up the prod tier: mainnet-shape ECS/Fargate + ALB + RDS + CloudFront + WAF, in a separate
AWS account, `eu-west-2`. It mirrors the staging tier
([staging-deploy-runbook.md](./staging-deploy-runbook.md)) — if staging works, prod works. The
branch / tag / security model is in [ci-and-release-strategy.md](./ci-and-release-strategy.md).

Each item is marked **done** or **todo**. Markers reflect what's been applied so far — adjust as
you go. Run Terraform with prod-account credentials; region is `eu-west-2` throughout. Nothing here
is triggered from a branch — the final prod roll runs from a `v*` tag via `deploy-backend-prod.yml`.

## Phase 0 — Prerequisites

- **done** — Prod AWS account + `obsidion-tfstate-prod` state bucket
  (`iac/scripts/bootstrap-tfstate.sh`; the Phase 1 apply already used it).
- **done** — Prod OIDC admin role applied (`iac/envs/prod/app`, `module.oidc`): `terraform output
  oidc_role_arn` → GitHub secret `AWS_DEPLOY_ROLE_PROD`. Verify it's set.
- **todo** — `production` GitHub Environment created with **required reviewers** (repo Settings →
  Environments) — the deploy approval gate; the workflow assumes it exists.
- **todo** — `zk.money` hosted zone exists in the prod account (`core.tf`'s `aws_route53_zone` data
  source resolves it at plan time).
- **todo** — GitHub secret `OXIDE_SUBMODULE_PAT` present (vendored oxide submodule during build).

## Phase 1 — Operator signing keys (the seed)

The prod root's first slice — account-service's KMS signing keys plus the SSM secret shells.

- **done** — domainOwner KMS signing key created (`terraform apply` of `secrets.tf`):
  `module.account_service_domain_owner` (BYOK).
- **done** — domainOwner BYOK material imported (`iac/scripts/kms-import-hex.sh` /
  `kms-import-material.sh`; see
  [prod env README, step 2](../envs/prod/app/README.md#2-import-the-domainowner-material-byok)). The key
  is active — no longer `PendingImport`.
- **done** — Derive + record the key address for the Phase 6 on-chain wiring, e.g.
  `node iac/scripts/kms-eoa-address.mjs "$(terraform -chdir=iac/envs/prod/app output -raw
  domain_owner_alias)"`.
- **todo** — Retire the paymaster-signer KMS key + bundler SSM param (created by an earlier slice;
  sponsorship + bundling are Pimlico-hosted, so neither is used): the next `terraform apply`
  schedules the `account_service_paymaster_signer` KMS deletion (7-day window), and the seeded
  `/obsidion/prod/account-service/OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY` param can be deleted with
  `aws ssm delete-parameter`.
- **todo** — Seed the Pimlico credentials (`OXIDE_ACCOUNT_PIMLICO_API_KEY`,
  `OXIDE_ACCOUNT_PIMLICO_SPONSORSHIP_POLICY_ID`) via `iac/scripts/seed-prod-secrets.sh` after
  creating the sponsorship policy in the Pimlico dashboard — it is the spend cap.

> The KMS-signing PoC keys (`module.eoa` / `module.eoa_byok`) are gone from the config; the apply
> that drops them schedules a 7-day KMS deletion (their funded EOA is preserved offline). See the
> prod env README's teardown section.

## Phase 2 — Foundation, address registry, images

The big apply — `core.tf` (VPC/ALB/RDS/ECS cluster/ECR/WAF/bastion + zone lookup + edge/ALB certs),
`address-registry.tf`, `account-service` (the only service wired up so far —
`email-registry` is deferred; see "Re-enabling deferred services" below), and the remaining SSM
shells. Chicken-and-egg with the immutable ECR: services can't pull images before they're pushed,
images can't push before the ECR exists.

By default (`publish_dns = false`) the apply creates **no** public `<service>.zk.money` records —
services stand up on their `*.cloudfront.net` domains only, undiscoverable under zk.money until you
publish at launch (Phase 7). The `*.zk.money` ACM cert is still issued (visible in CT logs).

- **todo** — 2a. Apply the tier. `terraform apply` from `iac/envs/prod/app`. Stands up the foundation
  (incl. the `obsidion-prod` ECR + the SSM `REPLACE` shells), the address registry, and the ECS
  services. **Services will crashloop here** — no image tag exists yet (2b), DBs aren't bootstrapped
  (Phase 4), secrets are unseeded (Phase 3). Each service's `deployment_circuit_breaker`
  auto-rolls-back; that's expected. This first apply MUST pass
  `-var 'account_service_track_deployed_image=false'` — the var now defaults to `true` (steady-state
  reuses the CI-rolled image), but the track data source errors on a not-yet-existing task-def
  family, so override it for the cold apply only.
- **todo** — 2b. Build + push images. Dispatch `deploy-backend-prod.yml` with
  **`build_only: true`** (empty `services` = account-service only while email-registry is
  deferred) — builds + pushes to ECR as `obsidion-prod:<service>-<sha>` and **skips the roll** (the
  roll is the Phase-7 `v*`-tag run).
  Needs one reviewer approval (a prod-ECR write). Note the 8-char SHA.
- **todo** — 2c. Pin the image: re-apply with `-var 'account_service_image_tag=<sha>' -var
  'account_service_track_deployed_image=false'` so Terraform writes the real image into the task-def.
  No separate flip step — `track_deployed_image` defaults to `true`, so every later apply reuses the
  CI-rolled image automatically.

The address registry (S3 + CloudFront) is created here but **populated by the contract deploy**
(Phase 5), not the backend workflow.

## Phase 3 — Seed the remaining SSM secrets

Run the seeder. Prod's `service-secret` module is `create_parameters = false`, so Terraform never
creates or reads these values — the seeder is their sole owner (values never enter tfstate). It can
run any time after the Phase-1 KMS keys exist; there are no TF shells to collide with.

    iac/scripts/seed-prod-secrets.sh

It's idempotent — every param is skipped if already set, so the admin key from Phase 1 is left
alone (nothing is categorically excluded; the skip is just a consequence of the value already
existing). It:

- **generates** `common/ADMIN_SECRET_KEY` and `common/FPC_PASSWORD` if unset, backing up any
  freshly generated value to a 0600 file;
- **prompts** for `common/L1_RPC_URL`, account-service's `OXIDE_ACCOUNT_L1_RPC_URL` +
  `OXIDE_ACCOUNT_{REGISTRY,FACTORY}` — leave the contract addresses blank until Phase 5, then
  re-run to fill them — and the Pimlico credentials
  (`OXIDE_ACCOUNT_PIMLICO_API_KEY`, `OXIDE_ACCOUNT_PIMLICO_SPONSORSHIP_POLICY_ID`);
- **hardcodes** `email-registry/{ALLOWED_PAYLINK_DOMAINS,EMAIL_REGISTRY_URL}` from `--domain`
  (default `zk.money`) — **currently commented out**, email-registry is deferred;
- leaves `*/DATABASE_URL` to `rds-bootstrap.sh` (Phase 4).

Confirm with `TIER=prod iac/scripts/validate-secrets.sh` (the deploy gate). It cross-checks the
expected-key manifest (`iac/scripts/secrets-expected/prod.txt`) — required now that prod has no
`REPLACE` shells to scan — and fails on any missing or unseeded required key. `DATABASE_URL` and the
Phase-5 contract addresses (`OXIDE_ACCOUNT_{REGISTRY,FACTORY,PAYMASTER}`) are deferred (reported as
info, never block the gate).

## Phase 4 — Bootstrap the databases

RDS exists after Phase 2 (account-service needs it — RDS is NOT email-registry infra, so it
stays even with email-registry deferred). Run `iac/scripts/rds-bootstrap.sh` from the bastion (SSM
Session Manager) with `TIER=prod`; it creates a DB + LOGIN role per service and writes
`/obsidion/prod/<service>/DATABASE_URL`. Its `SERVICES` list covers `account-service` for the initial
launch (`email-registry` is commented out — deferred).

- **todo** — `aws ssm start-session --target "$(terraform -chdir=iac/envs/prod/app output -raw
  bastion_instance_id)"`, then run the script with `TIER=prod` and `RDS_MASTER_SECRET_ARN` /
  `RDS_ENDPOINT` / `RDS_PORT` from the terraform outputs.
- **todo** — Apply account-service DB migrations through an RDS tunnel (the runtime image has no AWS
  CLI) — see [the staging runbook, AS-7](./staging-deploy-runbook.md#as-7--apply-schema-migrations)
  for the tunnel pattern. For a release carrying a data migration (first: `008`, the
  plaintext-identity purge), run the migrate step before AND after the image roll — the trailing
  run purges rows the outgoing task generation wrote during the ECS overlap; a missed run degrades
  retention timing, never correctness.

## Phase 5 — Deploy mainnet contracts + publish the address registry

- **todo** — Deploy contracts to mainnet and upload `addresses/<version>.json` +
  `addresses/latest.json` to the address-registry S3 bucket. **Gap:** there is no
  `deploy-contracts-prod.yml` yet (only dev / staging) — build it from
  `deploy-contracts-staging.yml`, or run `deploy.ts --network mainnet` by hand and upload. Services
  read the registry via the `address_registry_url` output.

## Phase 6 — On-chain wiring (account-service)

Once the mainnet contracts and the Phase-1 key addresses are known:

- **todo** — domainOwner: authorize its address to sign `NameClaim` on the `Registry`.
- The task-role `kms:Sign` grant is Terraform-managed (`account-service.tf` →
  `aws_iam_role_policy.account_service_kms_sign`), so it lands with the Phase-2 apply — confirm it.

## Phase 7 — Cut the release

- **todo** — Phased first launch (recommended): `account_service_enabled_services = "domain"` first
  — proves App-Attest with nothing sponsorable — then flip to `"domain,paymaster,bundler"` once the
  Pimlico credentials are seeded.
- **todo** — Reset the stale `main` to `next`, promote, and tag `v-X.Y.Z` on `main`.
- **todo** — The `v*` tag triggers `deploy-backend-prod.yml`; it **pauses for reviewer approval**
  (the `production` environment) before building + rolling — the first actual service roll.
- **todo** — Verify healthy on the `*.cloudfront.net` domains first (the ECS ones need a
  `-H "Host: <service>.zk.money"` override — the ALB routes by that host header).
- **todo** — Publish DNS: set `publish_dns = true` and `terraform apply` — creates the
  `*.zk.money` A-alias records (just `account` for the initial launch; the addresses record is
  separate). Only once the services are healthy, so the hostnames resolve straight to working
  services.
- **todo** — Smoke: `curl -fsS https://account.zk.money/health` (email-registry deferred).

## Incident controls

- **FREEZE** — account-service's kill switch: set an ad-hoc SSM param
  `/obsidion/prod/account-service/FREEZE=true` and force a new deployment; every mutating handler
  503s while `/health` stays live. The domainOwner key is non-rotatable, so on a suspected leak
  FREEZE is the only fast stop.
- **Rollback** — each ECS service has a `deployment_circuit_breaker` (auto-rollback on a failed
  deploy); to roll back manually, re-point the service at an earlier task-def revision.

## Re-enabling deferred services (email-registry)

`email-registry` (+ its `email-registry-jwk-cron`) is **deferred from the initial prod
launch (2026-07-14)** — only `account-service` ships first. It is commented out (not deleted), so
re-enabling is uncommenting the blocks below and re-running the relevant phases. `account-service`
and all shared infra (VPC/ALB/RDS/ECR/WAF/CloudFront/bastion) are unaffected — **RDS stays regardless**
because account-service needs it.

Reverse the deferral in this order:

1. **Terraform** — uncomment the whole of `iac/envs/prod/app/email-registry.tf` (wrapped in a
   `/* … */` block under a `DEFERRED` header — delete the header + the `/*`/`*/` fences). In
   `iac/envs/prod/app/secrets.tf`, uncomment the `email-registry = { … }` entry in `local.secrets`.
   (Optionally re-tidy the `core.tf` "ECS foundation" / "Bastion" comments.)
2. **DB** — add `"email-registry:email_registry"` back to `SERVICES` in
   `iac/scripts/rds-bootstrap.sh`, and re-run it from the bastion (Phase 4) to create the
   email-registry DB + `DATABASE_URL`.
3. **Secrets** — uncomment the two `email-registry/*` `hardcode` lines in
   `iac/scripts/seed-prod-secrets.sh`, then re-run the seeder (Phase 3) to seed
   `ALLOWED_PAYLINK_DOMAINS` + `EMAIL_REGISTRY_URL`.
4. **CI workflow** — in `.github/workflows/deploy-backend-prod.yml`, uncomment: the
   `email-registry` / `email-registry-jwk-cron` entries in `SERVICE_TO_IMAGE`; restore
   `NEED=([email-registry]=1 [account-service]=1)` as the default and the `email_registry`
   `$GITHUB_OUTPUT` echo; the `Build + push (email-registry)` step; and the two `plan-roll` matrix
   entries. Restore the error-message "Valid:" list. Update DESIGN.md §4.3's
   `deploy-backend-prod.yml` row so it no longer describes email-registry as deferred.
5. **Apply + roll** — `terraform apply` (creates the service, its CloudFront distribution,
   and the `x-origin-verify`-gated ALB listener rule), then a `build_only` dispatch to push the
   image, then the normal `v*`-tag roll. Flip `publish_dns` records + smoke `email-registry`
   as in Phase 7.

Sanity check before applying: `terraform -chdir=iac/envs/prod/app state list | grep -i email`
shows what will be created (or, if any shells linger from an earlier apply, were destroyed by the
deferral and are now re-created).
