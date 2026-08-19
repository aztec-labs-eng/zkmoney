---
title: Prod tier deploy runbook
---

# Prod tier deploy runbook

Bring up the prod tier: mainnet-shape ECS/Fargate + ALB + RDS + CloudFront + WAF, in a separate
AWS account, `eu-west-2`. It mirrors the staging tier
([staging-deploy-runbook.md](./staging-deploy-runbook.md)) — if staging works, prod works. The
branch / tag / security model is in DESIGN.md §4 (CI and release management).

Each item is marked **done** or **todo**. Markers reflect what's been applied so far — adjust as
you go. Run Terraform with prod-account credentials; region is `eu-west-2` throughout. Nothing here
is triggered from a branch — the final prod roll is a `deploy-new-version.yml` dispatch (target: prod) from `main`'s tip.

## Phase 0 — Prerequisites

- **done** — Prod AWS account + `obsidion-tfstate-prod` state bucket
  (`iac/scripts/bootstrap-tfstate.sh`; the Phase 1 apply already used it).
- **done** — Prod OIDC admin role applied (now `iac/accounts/prod/deploy-role.tf`,
  `module.deploy_oidc`): `terraform output deploy_oidc_role_arn` → GitHub secret
  `AWS_DEPLOY_ROLE_PROD`. Verify it's set.
- **todo** — `production` GitHub Environment created with **required reviewers** (repo Settings →
  Environments) — the deploy approval gate; the workflow assumes it exists.
- **todo** — `zk.money` hosted zone exists in the prod account (the backend-tier module's `aws_route53_zone`
  data source resolves it at plan time).
- **todo** — GitHub secret `OXIDE_SUBMODULE_PAT` present (vendored oxide submodule during build).

## Phase 1 — Operator signing keys (the seed)

The prod root's first slice — account-service's KMS signing keys plus the SSM secret shells.

- **done** — domainOwner KMS signing key created (`terraform apply`):
  `module.backend_tier.module.account_service_domain_owner` (BYOK).
- **done** — domainOwner BYOK material imported (`iac/scripts/kms-import-hex.sh` /
  `kms-import-material.sh`; see
  [the deployment root README, "Bring-up"](../deployment/README.md#bring-up)). The key
  is active — no longer `PendingImport`.
- **done** — Derive + record the key address for the Phase 6 on-chain wiring, e.g.
  `node iac/scripts/kms-eoa-address.mjs "$(TF_DATA_DIR=.terraform-prod terraform
  -chdir=iac/deployment output -raw domain_owner_alias)"`.
- **todo** — Retire the paymaster-signer KMS key + bundler SSM param (created by an earlier slice;
  sponsorship + bundling are Pimlico-hosted, so neither is used): the next `terraform apply`
  schedules the `account_service_paymaster_signer` KMS deletion (7-day window), and the seeded
  `/obsidion/prod/account-service/OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY` param can be deleted with
  `aws ssm delete-parameter`.
- **todo** — Seed the Pimlico credentials (`OXIDE_ACCOUNT_PIMLICO_API_KEY`,
  `OXIDE_ACCOUNT_PIMLICO_SPONSORSHIP_POLICY_ID`) via `iac/scripts/seed-secrets.sh prod` after
  creating the sponsorship policy in the Pimlico dashboard — it is the spend cap.

> The KMS-signing PoC keys (`module.eoa` / `module.eoa_byok`) are gone from the config; the apply
> that drops them schedules a 7-day KMS deletion (their funded EOA is preserved offline). See the
> prod env README's teardown section.

## Phase 2 — Foundation, address registry, images

The big apply — the backend-tier foundation (VPC/ALB/RDS/ECS cluster/ECR/WAF/bastion + zone lookup
+ edge/ALB certs), the address registry, `account-service` (the only service enabled so far —
`oidc-jwk-cron` is deferred; see "Re-enabling deferred services" below), and the remaining SSM
shells. Chicken-and-egg with the immutable ECR: services can't pull images before they're pushed,
images can't push before the ECR exists.

By default (`publish_dns = false`) the apply creates **no** public `<service>.zk.money` records —
services stand up on their `*.cloudfront.net` domains only, undiscoverable under zk.money until you
publish at launch (Phase 7). The `*.zk.money` ACM cert is still issued (visible in CT logs).

- **todo** — 2a. Apply the tier. `terraform apply -var environment=prod` from `iac/deployment`
  (prod backend-config at init — see that root's README). Stands up the foundation
  (incl. the `obsidion-prod` ECR + the SSM `REPLACE` shells), the address registry, and the ECS
  services. **Services will crashloop here** — no image tag exists yet (2b), DBs aren't bootstrapped
  (Phase 4), secrets are unseeded (Phase 3). Each service's `deployment_circuit_breaker`
  auto-rolls-back; that's expected. This first apply MUST pass
  `-var 'account_service_track_deployed_image=false'` — the var now defaults to `true` (steady-state
  reuses the CI-rolled image), but the track data source errors on a not-yet-existing task-def
  family, so override it for the cold apply only.
- **todo** — 2b. Build + push images: no standalone build dispatch exists — the Phase-7
  `deploy-new-version.yml` run builds, pushes to ECR as `obsidion-prod:<service>-<sha>`, and rolls
  in one dispatch. Services keep crashlooping until that run lands (2a's circuit-breaker note).
  To pre-push earlier, `scripts/deployctl backend deploy --target prod --build-only` from a
  workstation with prod credentials and Docker. Note the 8-char SHA for 2c.
- **todo** — 2c. Pin the image: re-apply with `-var 'account_service_image_tag=<sha>' -var
  'account_service_track_deployed_image=false'` so Terraform writes the real image into the task-def.
  No separate flip step — `track_deployed_image` defaults to `true`, so every later apply reuses the
  CI-rolled image automatically.

The address registry (S3 + CloudFront) is created here but **populated by the contract deploy**
(Phase 5), not the backend workflow.

## Phase 3 — Seed the remaining SSM secrets

Run the seeder. The `service-secret` module computes IAM patterns only, so Terraform never
creates or reads these values — the seeder is their sole owner (values never enter tfstate). It can
run any time after the Phase-1 KMS keys exist; there are no TF shells to collide with.

    iac/scripts/seed-secrets.sh prod

It's idempotent — every param is skipped if already set, so the admin key from Phase 1 is left
alone (nothing is categorically excluded; the skip is just a consequence of the value already
existing). It:

- **generates** `common/ADMIN_SECRET_KEY` and `common/FPC_PASSWORD` if unset, backing up any
  freshly generated value to a 0600 file;
- **prompts** for `common/L1_RPC_URL`, account-service's `OXIDE_ACCOUNT_L1_RPC_URL`, and the
  Pimlico credentials (`OXIDE_ACCOUNT_PIMLICO_API_KEY`,
  `OXIDE_ACCOUNT_PIMLICO_SPONSORSHIP_POLICY_ID`);
- leaves `OXIDE_ACCOUNT_REGISTRY` to `.github/scripts/sync-oxide-pins.sh prod` (run it once the
  oxide env manifest carries the mainnet stack). `OXIDE_ACCOUNT_FACTORY` is **operator-seeded, never
  oxide-synced** on prod — mainnet's manifest carries only a zero placeholder; the value is our
  self-deployed factory from the registry `l1Addresses.mainnet.factory`
  (`seed-secrets.sh prod --rotate account-service/OXIDE_ACCOUNT_FACTORY` to set or rotate it);
- leaves `*/DATABASE_URL` to `rds-bootstrap.sh` (Phase 4).

Confirm with `TIER=prod iac/scripts/validate-secrets.sh` (the deploy gate). It cross-checks the
tier's required keys from `iac/secrets/manifest.json` — required now that prod has no `REPLACE`
shells to scan — and fails on any missing or unseeded required key. Only `DATABASE_URL` is
deferred (reported as info, never blocks the gate).

## Phase 4 — Bootstrap the databases

RDS exists after Phase 2 (account-service needs it). Run `iac/scripts/rds-bootstrap.sh` from
the bastion (SSM Session Manager) with `TIER=prod`; it creates a DB + LOGIN role per service and
writes `/obsidion/prod/<service>/DATABASE_URL`. Its `SERVICES` list covers `account-service` and
`zkmoney-api`.

- **todo** — `aws ssm start-session --target "$(TF_DATA_DIR=.terraform-prod terraform
  -chdir=iac/deployment output -raw bastion_instance_id)"`, then run the script with
  `TIER=prod` and `RDS_MASTER_SECRET_ARN` /
  `RDS_ENDPOINT` / `RDS_PORT` from the terraform outputs.
- **todo** — Apply account-service DB migrations through an RDS tunnel (the runtime image has no AWS
  CLI) — see [the staging runbook, AS-7](./staging-deploy-runbook.md#as-7--apply-schema-migrations)
  for the tunnel pattern. For a release carrying a data migration (first: `008`, the
  plaintext-identity purge), run the migrate step before AND after the image roll — the trailing
  run purges rows the outgoing task generation wrote during the ECS overlap; a missed run degrades
  retention timing, never correctness.

## Phase 5 — Deploy mainnet contracts + publish the address registry

- **todo** — Deploy contracts to mainnet and upload `addresses/<version>.json` +
  `addresses/latest.json` to the address-registry S3 bucket — a `deploy-new-version.yml` dispatch
  (contracts enabled) once the prerequisites hold, or the direct CLI per `docs/deploy-runbook.md`.
  Prerequisites either way: the ClaimFPC mainnet pin landed in `CLAIM_FPC_ADDRESS_PINS`, and
  `deploy/OXIDE_EXPECTED_GIT_SHA` seeded (the wrapper reads it and the factory acknowledgement —
  `account-service/OXIDE_ACCOUNT_FACTORY` — from SSM). A **first factory provision** is
  direct-CLI-only (`ALLOW_MAINNET_FACTORY_DEPLOY=1`; pipeline-driven runs refuse the arm) and stops
  before L2 work so the address can propagate. Services read the registry via the
  `address_registry_url` output.

## Phase 6 — On-chain wiring (account-service)

Once the mainnet contracts and the Phase-1 key addresses are known:

- **todo** — domainOwner: authorize its address to sign `NameClaim` on the `Registry`.
- The task-role `kms:Sign` grant is Terraform-managed (backend-tier's
  `aws_iam_role_policy.account_service_kms_sign`), so it lands with the Phase-2 apply — confirm it.

## Phase 7 — Cut the release

- **todo** — Phased first launch (recommended): `account_service_enabled_services = "domain"` first
  — proves App-Attest with nothing sponsorable — then flip to `"domain,paymaster,bundler"` once the
  Pimlico credentials are seeded.
- **todo** — Dispatch `release-prod.yml`: fast-forwards `main` to `next`'s tip (reviewer-gated;
  no tag is cut).
- **todo** — Dispatch `deploy-new-version.yml` (target: prod, `skip_contracts: true`) from `main`;
  it **pauses for reviewer approval** (the `production` environment) before building + rolling —
  the first actual service roll.
- **todo** — Verify healthy on the `*.cloudfront.net` domains first (the ECS ones need a
  `-H "Host: <service>.zk.money"` override — the ALB routes by that host header).
- **todo** — Publish DNS: set `publish_dns = true` and `terraform apply` — creates the
  `*.zk.money` A-alias records (just `account` for the initial launch; the addresses record is
  separate). Only once the services are healthy, so the hostnames resolve straight to working
  services.
- **todo** — Smoke: `curl -fsS https://account.zk.money/health`.

## Incident controls

- **FREEZE** — account-service's kill switch: set an ad-hoc SSM param
  `/obsidion/prod/account-service/FREEZE=true` and force a new deployment; every mutating handler
  503s while `/health` stays live. The domainOwner key is non-rotatable, so on a suspected leak
  FREEZE is the only fast stop.
- **Rollback** — each ECS service has a `deployment_circuit_breaker` (auto-rollback on a failed
  deploy); to roll back manually, re-point the service at an earlier task-def revision.

## Re-enabling deferred services (oidc-jwk-cron)

`oidc-jwk-cron` (the OidcKeyRegistry JWK sync worker) is **deferred from the initial prod
launch (2026-07-14)** — only `account-service` ships first. It is gated off behind a tier flag, so
re-enabling is one flag flip and re-running the relevant phases. `account-service`
and all shared infra (VPC/ALB/RDS/ECR/WAF/CloudFront/bastion) are unaffected. The cron has no
HTTP surface, no DNS record, and no database — it is a scheduled ECS task only.

Reverse the deferral in this order:

1. **Terraform** — in `iac/deployment/environment.tf`, flip `enable_oidc_jwk_cron`'s
   prod branch to `true`.
   The backend-tier module then declares the EventBridge-scheduled task and the `oidc-jwk-cron`
   secret bundle (the same definitions staging runs). The cron reads `ADMIN_SECRET_KEY` +
   `FPC_PASSWORD` from `/obsidion/prod/common/` — both already seeded in Phase 3.
2. **CI workflow** — nothing to edit: the deployed service set resolves from the tier's facts,
   so the flipped flag adds `oidc-jwk-cron` on the next deploy.
3. **Apply + roll** — `terraform apply` (creates the scheduled task + log group), then a
   `deploy-new-version.yml` (target: prod) dispatch builds + rolls it (register-only for
   scheduled tasks).

Sanity check before applying: `TF_DATA_DIR=.terraform-prod terraform -chdir=iac/deployment
state list | grep -i jwk` shows what will be created.
