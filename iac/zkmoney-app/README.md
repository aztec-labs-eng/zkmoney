# iac/zkmoney-app

**One root, two tiers.** This root is a thin instantiation of `iac/modules/app-tier` —
every resource definition lives in that module. Which tier a run shapes is a single runtime
flag, `-var environment=staging|prod`; every per-tier value (account, zone, sizing, which
services are enabled, secret posture, key mode) is an inline `environment` ternary on the
module call in `environment.tf`. Staging is a faithful replica of prod on testnet: the
meaningful differences are those ternary branches, and nothing else.

State stays split: one S3 backend per tier, injected at init (partial backend config — the
keys keep their pre-consolidation `iac/envs/<env>/app` paths on purpose). A wrong pairing of
flag vs credentials/backend dies before planning: `environment.tf` postconditions the caller
account against the flagged environment's account id.

Operator knobs (image tags, `track_deployed_image` flips, `publish_dns`, Lambda zip paths)
stay variables in `variables.tf`. The two whose *default* differs per tier
(`account_service_enabled_services`, `oidc_jwk_cron_track_deployed_image`) default to `null`
and coalesce against a per-tier ternary.

## Invocation

Local plans keep the two tiers' `.terraform` dirs apart with `TF_DATA_DIR` (gitignored):

```sh
cd iac/zkmoney-app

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

`iac/scripts/tf.sh <env> zkmoney-app <cmd>` wraps exactly this (data dir, backend, `-var environment`).

CI does the same via `scripts/deployctl infra plan|deploy --target staging|prod`, which shells out
to `.github/scripts/tf-plan.sh` / `tf-apply.sh`. Reading outputs for the runbooks:

```sh
TF_DATA_DIR=.terraform-prod terraform -chdir=iac/zkmoney-app output -raw bastion_instance_id
```

## What this manages

Via `module.app_tier`, per tier: VPC, RDS Postgres, ECS cluster + services
(account-service everywhere; oidc-jwk-cron, zkmoney-api, config-service where the
tier's enable flags say so), ALB, the shared-backend and canonical-wallet CloudFront WAFs, public DNS/ACM-cert wiring, the
address-registry and config-service static stores, the staging-only prod-backed wallet preview
host (`web_wallet_prod_preview_zone`), and the SSM parameter layer — REPLACE
shells created by Terraform on staging (`create_secret_parameters = true`), created entirely
out-of-band by the seeder on prod so no secret value ever enters TF state.

The GitHub Actions OIDC roles live in the account roots, not here: staging's in
`iac/accounts/staging`, prod's admin deploy role in `iac/accounts/prod/deploy-role.tf`. The one
exception is `web-wallet-preview-role.tf`: the previews/*-only publish role for prod-backed wallet
previews, created on staging beside the bucket it scopes (docs/deploy-runbook.md §3.7).

## Bring-up

Full sequences live in the runbooks: `iac/docs/staging-deploy-runbook.md` and
`iac/docs/prod-deploy-runbook.md` (prod adds DB bootstrap, secret seeding, and the
domainOwner KMS BYOK import — `iac/scripts/kms-import-hex.sh` /
`kms-import-material.sh`, then derive the EOA with `iac/scripts/kms-eoa-address.mjs`).
`publish_dns = false` keeps a pre-launch bring-up publicly undiscoverable (services stand up
on `*.cloudfront.net` only; the wildcard ACM cert is still issued and visible in CT logs).

### Web-wallet basic-auth launch control

`environment.tf` keeps `web_wallet_basic_auth_required` as a checked-in map with one entry per tier. While an entry is `true`, the edge returns `503` for gated requests if the `basic-auth` KeyValueStore value is missing or unreadable; a configured value challenges unauthorized requests with `401`.

The launch campaign is served under `/launch` on the same hosts (docs/campaign/same-origin.md) behind the same gate. Public without a credential: `GET`/`HEAD` of `/og.png`, `/link`, `/request` and `/launch/og.png` on hosts serving a wallet (link-preview crawlers), every method of `/launch/api/admission/verify` (the desktop wallet's cross-origin admission check), and `POST /svc/usage/events` and `POST /svc/usage/error-reports` on the exact configured wallet alias, so credential-free campaign metrics and reports can reach the server-side proxy. Every other method and path retains the gate. Campaign previews use the canonical staging wallet metrics destination; their own pages and service paths stay protected. The KVS also holds `campaign-origin-secret`, the stamp the campaign API requires on `/launch/api/*`; those answer 503 without it. See [Metrics environments](../../docs/analytics/environments.md#campaign-delivery-diagnostic) for the delivery diagnostic.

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

1. `terraform apply -target=module.app_tier.module.secrets`
2. `terraform apply -target=module.app_tier.module.ecr`
3. Build + push real images (a `build_only` dispatch of the tier's deploy-backend workflow,
   or manually), pinning each `*_image_tag` to the pushed SHA with
   `*_track_deployed_image=false` for the first full apply.
4. `terraform apply`, then flip track back to true (see the runbooks).

## moved.tf

Carries the `backend_tier` -> `app_tier` module rename. Both tiers' state holds every resource
under the old prefix, so the plan must show no resource changes on either. Delete once staging and
prod have each applied past the rename.
