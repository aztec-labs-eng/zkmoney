# iac/deployment

**One root, three tiers.** This root is a thin instantiation of `iac/modules/backend-tier` —
every resource definition lives in that module. Which tier a run shapes is a single runtime
flag, `-var environment=dev|staging|prod`; every per-tier value (account, zone, sizing, which
services are enabled, secret posture, key mode) is an inline `environment` ternary on the
module call in `environment.tf`. Staging is a faithful replica of prod on testnet, and dev a
faithful replica of staging: the meaningful differences are those ternary branches, and nothing
else. Dev starts from the staging shape, with two deliberate security/migration differences:
origin verification is enabled from its first bring-up, and wallet previews remain staging-only
until they move behind a separate dev preview RP-ID boundary. The remaining differences are values
the tier name derives — zone, account, registry bucket, profile id and campaign origin.

State stays split: one S3 backend per tier, injected at init (partial backend config — the
keys keep their pre-consolidation `iac/envs/<env>/app` paths on purpose, and dev's bucket keeps
its pre-`obsidion-` name, `zkmoney-tfstate-dev`). A wrong pairing of
flag vs credentials/backend dies before planning: `environment.tf` postconditions the caller
account against the flagged environment's account id.

Operator knobs (image tags, `track_deployed_image` flips, `publish_dns`, Lambda zip paths)
stay variables in `variables.tf`. The two whose *default* differs per tier
(`account_service_enabled_services`, `oidc_jwk_cron_track_deployed_image`) default to `null`
and coalesce against a per-tier ternary.

## Invocation

Local plans keep each tier's `.terraform` dir apart with `TF_DATA_DIR` (gitignored):

```sh
cd iac/deployment

# dev
TF_DATA_DIR=.terraform-dev terraform init \
  -backend-config=bucket=zkmoney-tfstate-dev \
  -backend-config=key=iac/envs/dev/app/terraform.tfstate
TF_DATA_DIR=.terraform-dev terraform plan -var environment=dev

# staging
TF_DATA_DIR=.terraform-staging terraform init \
  -backend-config=bucket=obsidion-tfstate-staging \
  -backend-config=key=iac/envs/staging/app/terraform.tfstate
TF_DATA_DIR=.terraform-staging terraform plan -var environment=staging

# prod (prod-account credentials)
TF_DATA_DIR=.terraform-prod terraform init \
  -backend-config=bucket=obsidion-tfstate-prod \
  -backend-config=key=iac/envs/prod/app/terraform.tfstate
TF_DATA_DIR=.terraform-prod terraform plan -var environment=prod
```

`iac/scripts/tf.sh <env> deployment <cmd>` wraps exactly this (data dir, backend, `-var environment`).

CI does the same via `scripts/deployctl infra plan|deploy --target dev|staging|prod`, which shells out
to `.github/scripts/tf-plan.sh` / `tf-apply.sh`. Reading outputs for the runbooks:

```sh
TF_DATA_DIR=.terraform-prod terraform -chdir=iac/deployment output -raw bastion_instance_id
```

## What this manages

Via `module.backend_tier`, per tier: VPC, RDS Postgres, ECS cluster + services
(account-service everywhere; oidc-jwk-cron, zkmoney-api, config-service where the
tier's enable flags say so), ALB, the shared-backend and canonical-wallet CloudFront WAFs, public DNS/ACM-cert wiring, the
address-registry and config-service static stores, and the SSM parameter layer's IAM — every
tier's parameters are written entirely out-of-band by `iac/scripts/seed-secrets.sh`, so no secret
value enters TF state.

The GitHub Actions OIDC roles live in the account roots, not here: dev's in `iac/accounts/dev`,
staging's in `iac/accounts/staging`, prod's admin deploy role in
`iac/accounts/prod/deploy-role.tf`.

## Bring-up

Full sequences live in the runbooks: `iac/docs/staging-deploy-runbook.md` (the choreography a
greenfield dev bring-up follows too, with dev names) and `iac/docs/prod-deploy-runbook.md` (prod adds DB bootstrap, secret seeding, and the
domainOwner KMS BYOK import — `iac/scripts/kms-import-hex.sh` /
`kms-import-material.sh`, then derive the EOA with `iac/scripts/kms-eoa-address.mjs`).
`publish_dns = false` keeps a pre-launch bring-up publicly undiscoverable (services stand up
on `*.cloudfront.net` only; the wildcard ACM cert is still issued and visible in CT logs).

### Web-wallet basic-auth launch control

`environment.tf` keeps `web_wallet_basic_auth_required` as a checked-in map with one entry per
tier. While an entry is `true`, a missing or unreadable `basic-auth` KeyValueStore value makes the
wallet answer `503`; a configured value challenges unauthorized requests with `401`. `/bridge.html`
on a configured wallet host remains the deliberate exception for the campaign hand-off.

Making a tier public is deliberately two-step. First, review and apply a change setting only that
tier's map entry to `false` while leaving its KVS value present, so the existing curtain continues
to return `401`. After verifying the new CloudFront function is live, delete the obsolete
`basic-auth` key; only that second operation opens the wallet. To re-arm, put the key first (which
immediately restores the challenge even while the setting is false), then change the tier entry
back to `true`.

### First-time apply: chicken-and-egg with ECR

The ECR repo is `IMMUTABLE` and the service modules consume per-service image tags defaulting
to `"latest"` — a naive single apply creates ECS services that pull from an empty repo. On a
fresh tier:

1. `terraform apply -target=module.backend_tier.module.secrets`
2. `terraform apply -target=module.backend_tier.module.ecr`
3. Build + push real images (a `build_only` dispatch of the tier's deploy-backend workflow,
   or manually), pinning each `*_image_tag` to the pushed SHA with
   `*_track_deployed_image=false` for the first full apply.
4. `terraform apply`, then flip track back to true (see the runbooks).

## moved.tf

Carries prod's backend-tier extraction moves (#899): prod's live state predates the
extraction. No-ops on staging. Delete after prod app's first post-promotion apply.
