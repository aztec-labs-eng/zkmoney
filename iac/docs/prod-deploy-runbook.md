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
- **todo** — Prod OIDC admin role applied (`iac/iam/prod`): `terraform output oidc_role_arn` →
  GitHub secret `AWS_DEPLOY_ROLE_PROD`. Verify it's set.
- **todo** — `production` GitHub Environment created with **required reviewers** (repo Settings →
  Environments) — the deploy approval gate; the workflow assumes it exists.
- **todo** — `production` environment **variable** `OBSIDION_REGISTRY_BUCKET` set to the prod
  address-registry bucket (from the Phase-2 terraform outputs). The repo-level variable holds the
  **staging** bucket; the environment-scoped value overrides it for prod runs — without it,
  `deploy-contracts-prod.yml`'s S3 steps target the wrong account's bucket and fail.
- **todo** — `zk.money` hosted zone exists in the prod account (`core.tf`'s `aws_route53_zone` data
  source resolves it at plan time).
- **todo** — GitHub secret `OXIDE_SUBMODULE_PAT` present (vendored oxide submodule during build).

## Phase 1 — Operator signing keys (the seed)

The prod root's first slice — account-service's KMS signing keys plus the first seeded SSM values.

- **done** — KMS signing keys created (`terraform apply` of `secrets.tf`):
  `module.account_service_domain_owner` (BYOK) and `module.account_service_paymaster_signer`
  (AWS-generated).
- **done** — Bundler key seeded — a raw secp256k1 key at
  `/obsidion/prod/account-service/OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY` (generated with
  `cast wallet new`; see the prod env README).
- **done** — domainOwner BYOK material imported (`iac/scripts/kms-import-hex.sh` /
  `kms-import-material.sh`; see
  [prod env README, step 2](../envs/prod/README.md#2-import-the-domainowner-material-byok)). The key
  is active — no longer `PendingImport`.
- **done** — Derive + record the key addresses for the Phase 6 on-chain wiring, e.g.
  `node iac/scripts/kms-eoa-address.mjs "$(terraform -chdir=iac/envs/prod output -raw
  domain_owner_alias)"` (and `paymaster_signer_key_arn`).

> The KMS-signing PoC keys (`module.eoa` / `module.eoa_byok`) are gone from the config; the apply
> that drops them schedules a 7-day KMS deletion (their funded EOA is preserved offline). See the
> prod env README's teardown section.

## Phase 2 — Foundation, address registry, images

The big apply — `core.tf` (VPC/ALB/RDS/ECS cluster/ECR/WAF/bastion + zone lookup + edge/ALB certs),
`address-registry.tf`, and `account-service` (`email-registry`'s infra is enabled separately — see
"Enabling email-registry" below). No SSM parameter shells: prod is `create_parameters = false`, the
seeder owns every value (Phase 3). Chicken-and-egg with the immutable
ECR: services can't pull images before they're pushed, images can't push before the ECR exists.

By default (`publish_dns = false`) the apply creates **no** public `<service>.zk.money` records —
services stand up on their `*.cloudfront.net` domains only, undiscoverable under zk.money until you
publish at launch (Phase 7). The `*.zk.money` ACM cert is still issued (visible in CT logs).

- **todo** — 2a. Apply the tier. `terraform apply` from `iac/envs/prod`. Stands up the foundation
  (incl. the `obsidion-prod` ECR), the address registry, and the ECS
  services. **Services will crashloop here** — no image tag exists yet (2b), DBs aren't bootstrapped
  (Phase 4), secrets are unseeded (Phase 3). Each service's `deployment_circuit_breaker`
  auto-rolls-back; that's expected. This first apply MUST pass
  `-var 'account_service_track_deployed_image=false'` — the var now defaults to `true` (steady-state
  reuses the CI-rolled image), but the track data source errors on a not-yet-existing task-def
  family, so override it for the cold apply only.
- **todo** — 2b. Build + push images. Dispatch `deploy-backend-prod.yml` with
  **`build_only: true`** (empty `services` = account-service + email-registry) — builds + pushes to
  ECR as `obsidion-prod:<service>-<sha>` and **skips the roll** (the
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

It's idempotent — every param is skipped if already set, so the admin key + bundler key from Phase 1
are left alone (nothing is categorically excluded; the skip is just a consequence of the value
already existing). It:

- **generates** `common/ADMIN_SECRET_KEY`, `common/FPC_PASSWORD`, and
  `account-service/OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY` if unset (all three already done → skipped),
  backing up any freshly generated value to a 0600 file;
- **prompts** for `common/L1_RPC_URL`, `common/NODE_URL`, account-service's
  `OXIDE_ACCOUNT_L1_RPC_URL` + `OXIDE_ACCOUNT_{REGISTRY,FACTORY,PAYMASTER}`, and the `deploy/*`
  params `deploy-contracts-prod.yml` fetches (`L1_PRIVATE_KEY`, `GOOGLE_CLIENT_ID`,
  `OXIDE_MANIFEST_URL`, `OXIDE_VERSION`, `ACCOUNT_SERVICE_URL`) — leave the contract addresses
  blank until Phase 5, then re-run to fill them. The contracts workflow fetches its params
  fail-closed, so it is not dispatchable until every one it reads is non-empty;
- **hardcodes** `email-registry/{ALLOWED_PAYLINK_DOMAINS,EMAIL_REGISTRY_URL}` from `--domain`
  (default `zk.money`);
- leaves `*/DATABASE_URL` to `rds-bootstrap.sh` (Phase 4).

Confirm with `TIER=prod iac/scripts/validate-secrets.sh` (the deploy gate). It cross-checks the
expected-key manifest (`iac/scripts/secrets-expected/prod.txt`) — required now that prod has no
`REPLACE` shells to scan — and fails on any missing or unseeded required key. `DATABASE_URL` and the
Phase-5 contract addresses (`OXIDE_ACCOUNT_{REGISTRY,FACTORY,PAYMASTER}`) are deferred (reported as
info, never block the gate).

## Phase 4 — Bootstrap the databases

RDS exists after Phase 2 (account-service needs it). Run `iac/scripts/rds-bootstrap.sh` from the
bastion (SSM Session Manager) with `TIER=prod`; it creates a DB + LOGIN role per service and
writes `/obsidion/prod/<service>/DATABASE_URL`. Its `SERVICES` list covers `account-service`;
`email-registry`'s line is commented until its enable (see "Enabling email-registry" below).

- **todo** — `aws ssm start-session --target "$(terraform -chdir=iac/envs/prod output -raw
  bastion_instance_id)"`, then run the script with `TIER=prod` and `RDS_MASTER_SECRET_ARN` /
  `RDS_ENDPOINT` / `RDS_PORT` from the terraform outputs.
- **todo** — Apply account-service DB migrations through an RDS tunnel (the runtime image has no AWS
  CLI) — see [the staging runbook, AS-7](./staging-deploy-runbook.md#as-7--apply-schema-migrations)
  for the tunnel pattern.

## Phase 5 — Deploy mainnet contracts + publish the address registry

- **todo** — Dispatch `deploy-contracts-prod.yml` (contract version + an explicit `includes` set;
  gated by the `production` reviewers). It runs `deploy.ts --network mainnet`, always excludes
  `sponsorFPC`, and uploads `addresses/<version>.json` + the `addresses/latest.json` pointer.
  Services read the registry via the `address_registry_url` output. Ordering: an `includes`
  containing `claimFpc` needs account-service serving `/domain/info` first; oxide-owned mainnet
  registry rows are patched by `sync-from-oxide`, not by this workflow.

## Phase 6 — On-chain wiring (account-service)

Once the mainnet contracts and the Phase-1 key addresses are known:

- **todo** — domainOwner: authorize its address to sign `NameClaim` on the `Registry`.
- **todo** — paymaster-signer: `OxidePaymaster.setSigner(<addr>)` so the on-chain signer matches (a
  startup preflight fails closed otherwise).
- **todo** — bundler: allowlist its address on `OxidePaymaster` (`setBundlerAllowed`, or
  `packages/backend/account-service/scripts/allowlist-bundler.ts`) and fund it with L1 gas.
- The task-role `kms:Sign` grant is Terraform-managed (`account-service.tf` →
  `aws_iam_role_policy.account_service_kms_sign`), so it lands with the Phase-2 apply — confirm it.

## Phase 7 — Cut the release

- **todo** — Phased first launch (recommended): `account_service_enabled_services = "domain"` first
  — proves App-Attest with zero funds at risk — then flip to `"domain,paymaster,bundler"`.
- **todo** — Reset the stale `main` to `next`, promote, and tag `vX.Y.Z` on `main`.
- **todo** — The `v*` tag triggers `deploy-backend-prod.yml`; it **pauses for reviewer approval**
  (the `production` environment) before building + rolling — the first actual service roll.
- **todo** — Verify healthy on the `*.cloudfront.net` domains first (the ECS ones need a
  `-H "Host: <service>.zk.money"` override — the ALB routes by that host header).
- **todo** — Publish DNS: set `publish_dns = true` and `terraform apply` — creates the
  `*.zk.money` A-alias records (`account`, plus `email-registry` once enabled; the addresses record
  is separate). Only once the services are healthy, so the hostnames resolve straight to working
  services.
- **todo** — Smoke: `curl -fsS https://account.zk.money/health` (+
  `https://email-registry.zk.money/health` once enabled).

## Incident controls

- **FREEZE** — account-service's kill switch: set an ad-hoc SSM param
  `/obsidion/prod/account-service/FREEZE=true` and force a new deployment; every mutating handler
  503s while `/health` stays live. The domainOwner key is non-rotatable, so on a suspected leak
  FREEZE is the only fast stop.
- **Rollback** — each ECS service has a `deployment_circuit_breaker` (auto-rollback on a failed
  deploy); to roll back manually, re-point the service at an earlier task-def revision.

## Enabling email-registry

`email-registry` (+ its `email-registry-jwk-cron`) is in the launch topology, and the CI workflow
(`deploy-backend-prod.yml`) and the secret seeder already cover it — but its prod infra is
commented out, not applied. `account-service` and all shared infra
(VPC/ALB/RDS/ECR/WAF/CloudFront/bastion) are unaffected; RDS exists regardless because
account-service needs it.

Enable it in this order:

1. **Terraform** — uncomment the whole of `iac/envs/prod/email-registry.tf` (one `/* … */` block —
   delete the fences) and the `email-registry = { … }` entry in `local.secrets`
   (`iac/envs/prod/secrets.tf`). Run `terraform validate` — it catches anything undefined that
   crept in while the block was comment text.
2. **DB** — add `"email-registry:email_registry"` back to `SERVICES` in
   `iac/scripts/rds-bootstrap.sh`, and re-run it from the bastion (Phase 4) to create the
   email-registry DB + `DATABASE_URL`.
3. **Validation manifest** — in the same PR, add the email-registry keys
   (`ALLOWED_PAYLINK_DOMAINS`, `EMAIL_REGISTRY_URL`) to `iac/scripts/secrets-expected/prod.txt` so
   `validate-secrets.sh` enforces them from then on. (`DATABASE_URL` stays out — it is
   rds-bootstrap-owned and the gate's deferred-key handling reports it as info only.)
4. **Apply + roll** — `terraform apply` with `-var 'email_registry_track_deployed_image=false'`
   (first apply only — the track data source errors while the task-def family does not exist) and
   `-var 'email_registry_aztec_node_url=…'` (the runtime's mainnet Aztec node RPC). Creates the
   service, the cron, its CloudFront distribution, and the `x-origin-verify`-gated ALB listener
   rule. Then a `build_only` dispatch to push the image (built by default), and the normal
   `v*`-tag roll. Flip `publish_dns` + smoke `email-registry` as in Phase 7.

Sanity check before applying: `terraform -chdir=iac/envs/prod state list | grep -Ei 'email'` shows
what will be created.
