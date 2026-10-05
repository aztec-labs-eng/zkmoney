# iac/zkmoney-app

**One root, three tiers.** This root is a thin instantiation of `iac/modules/app-tier` —
every resource definition lives in that module. Which tier a run shapes is a single runtime
flag, `-var environment=dev|staging|prod`; every per-tier value (account, zone, sizing, which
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

Local plans keep the tiers' `.terraform` dirs apart with `TF_DATA_DIR` (gitignored):

```sh
cd iac/zkmoney-app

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

`iac/scripts/tf.sh <env> zkmoney-app <cmd>` wraps exactly this (data dir, backend, `-var environment`).

CI does the same via `scripts/deployctl infra plan|deploy --target dev|staging|prod`, which shells out
to `.github/scripts/tf-plan.sh` / `tf-apply.sh`. Reading outputs for the runbooks:

```sh
TF_DATA_DIR=.terraform-prod terraform -chdir=iac/zkmoney-app output -raw bastion_instance_id
```

## What this manages

Via `module.app_tier`, per tier: VPC, RDS Postgres, ECS cluster + services
(account-service everywhere; oidc-jwk-cron, zkmoney-api, config-service where the
tier's enable flags say so), ALB, the shared-backend and canonical-wallet CloudFront WAFs, public DNS/ACM-cert wiring, the
address-registry and config-service static stores, the staging-only prod-backed wallet preview
host (`web_wallet_prod_preview_zone`), the prod-only `*.zk.money` tag redirect distribution, and the SSM parameter layer — REPLACE
shells created by Terraform on staging (`create_secret_parameters = true`), created entirely
out-of-band by the seeder on prod so no secret value ever enters TF state.

The production tag redirect distribution is selected by `enable_tag_redirect_distribution = var.environment == "prod"` in `environment.tf`. When `publish_dns` is true, wildcard A and AAAA records send unclaimed single-label hosts to it. It sends `alice.zk.money/` to `https://invite.zk.money/@alice`; that invite endpoint resolves the campaign link, serves its preview card, and redirects unknown tags to the launch site. Exact service DNS records keep their own hosts. Staging's `*.staging.zk.money` remains assigned to wallet previews.

The GitHub Actions OIDC roles live in the account roots, not here: dev's in `iac/accounts/dev`, staging's in
`iac/accounts/staging`, prod's admin deploy role in `iac/accounts/prod/deploy-role.tf`. The one
exception is `web-wallet-preview-role.tf`: the previews/*-only publish role for prod-backed wallet
previews, created on staging beside the bucket it scopes (docs/deploy-runbook.md §3.7).

## Bring-up

Full sequences live in the runbooks: `docs/deploy-dev-tier.md`, `iac/docs/staging-deploy-runbook.md` and
`iac/docs/prod-deploy-runbook.md` (prod adds DB bootstrap, secret seeding, and the
domainOwner KMS BYOK import — `iac/scripts/kms-import-hex.sh` /
`kms-import-material.sh`, then derive the EOA with `iac/scripts/kms-eoa-address.mjs`).
`publish_dns = false` keeps a pre-launch bring-up publicly undiscoverable (services stand up
on `*.cloudfront.net` only; the wildcard ACM cert is still issued and visible in CT logs).

### Web-wallet basic-auth launch control

`environment.tf` keeps `web_wallet_basic_auth_required` as a checked-in map with one entry per tier. While an entry is `true`, the edge returns `503` for gated requests if the `basic-auth` KeyValueStore value is missing or unreadable; a configured value challenges unauthorized requests with `401`.

Only `POST /svc/usage/events` and `POST /svc/usage/error-reports` also bypass basic auth on the exact configured wallet alias, so credential-free campaign metrics and reports can reach the server-side proxy. While the key exists, every other method and path retains the gate. Campaign previews use the canonical staging wallet metrics destination. See [Metrics environments](../../docs/analytics/environments.md#campaign-delivery-diagnostic) for the delivery diagnostic.

Making a tier public is deliberately two-step. First, review and apply a change setting only that
tier's map entry to `false` while leaving its KVS value present, so the existing curtain continues
to return `401`. After verifying the new CloudFront function is live, delete the obsolete
`basic-auth` key; only that second operation opens the wallet. To re-arm, put the key first (which
immediately restores the challenge even while the setting is false), then change the tier entry
back to `true`. Staging's `wallet-pr-<n>` preview hosts share the gate, so the deletion opens them
too; the prod-backed preview host keeps its own `preview-basic-auth` gate.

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

## cloud-console reader

The cloud-console reader is the IAM role, KMS key and alias that [`cloud-console-reader`](../modules/app-tier/modules/cloud-console-reader/README.md) creates so that the console can read this tier's reader credential. `environment.tf` holds each tier's reader settings inline on the module call. The settings are checked in because CI and `iac/scripts/tf.sh` pass only `-var environment`. A reader that exists only because of a one-off `-var` is planned for removal by the next run without it.

Two variables change the result of one run. `cloud_console_reader_enabled` defaults to `true` and `cloud_console_reader` to `null`.

| Inputs | Reader |
| --- | --- |
| `cloud_console_reader_enabled = false` | None. An existing reader is planned for removal, whatever `cloud_console_reader` holds. |
| `cloud_console_reader` set | Exactly the given object. It replaces the checked-in settings, including the task role ARN. |
| Neither set | The tier's checked-in settings, if `local.cloud_console_task_role_arn` is set and the tier's entry is not null. Otherwise none. |

While `cloud_console_task_role_arn` is null, neither tier gets a reader from the checked-in settings; only a run that passes `cloud_console_reader` creates one. The checked-in parameter names and console ids are proposed values, not values read from a deployed reader or console registry entry.

### Setting the task role ARN

1. Read the ARN with `terraform output -raw task_role_arn` in the cloud-console repository's `infra/console`. Set it only after the console's bootstrap has created the role (see the module README's assumptions). The console source names the role `cloud-console-api-task` in the hosting account `482881544723`; take the value from the output, not from this name.
2. Check each tier for an existing reader with `iac/scripts/tf.sh <tier> zkmoney-app state list module.app_tier.module.cloud_console_reader`, and read its values with `iac/scripts/tf.sh <tier> zkmoney-app output cloud_console_reader`. If a tier has one, copy its parameter name, console environment id and label into that tier's entry. A different parameter name changes which parameter the reader role can read, so the stored credential would stop working. The console's web app selects id `staging` on a first visit, so keep that id for staging.
3. Set `cloud_console_task_role_arn` and plan both tiers. For a tier without a reader in state, the plan adds `aws_iam_role.reader`, `aws_iam_role_policy.reader`, `aws_kms_key.reader` and `aws_kms_alias.reader` under `module.app_tier.module.cloud_console_reader[0]`. For a tier whose reader has the same values, the plan shows no change to those resources.

### After a tier's apply

`terraform output cloud_console_reader` gives `role_arn`, `parameter_arn`, `kms_key_alias` and `registry_entry`.

- Add `role_arn` to `cloud_console.reader_role_arns` in `iac/accounts/staging` ([its README](../accounts/staging/README.md#reader-role-arns)) and to `reader_role_arns` in the console repository's `infra/console`. Keep the other tier's ARN in both lists.
- Create the database login and write the credential with `iac/scripts/cloud-console-reader-secret.sh`, as the [module README](../modules/app-tier/modules/cloud-console-reader/README.md#writing-and-rotating-the-credential) describes. `VERIFIED_REPORT_ENVIRONMENT` must equal `registry_entry.reportEnvironment`.
- The console owner copies `registry_entry` into the console's `ENVIRONMENTS` parameter and adds `enabled`.
- The console also needs a private network path to the tier's RDS instance. Neither this root nor the module creates it.

### Removing a reader

Removal deletes the reader role and schedules deletion of its KMS key. The SSM parameter and the database login are not managed by Terraform and stay. If a later run creates the reader again, it has a new key, and the console cannot decrypt the stored credential until an operator runs `cloud-console-reader-secret.sh --rotate`.

- For one run, pass `-var cloud_console_reader_enabled=false`. A later run creates the reader again only if its inputs select one, as the table above describes.
- To remove a tier's reader permanently, set that tier's entry to `null` in a reviewed change. Also remove its ARN from both `reader_role_arns` lists and its entry from the console's `ENVIRONMENTS` parameter.

## moved.tf

Carries the `backend_tier` -> `app_tier` module rename. Both tiers' state holds every resource
under the old prefix, so the plan must show no resource changes on either. Delete once staging and
prod have each applied past the rename.
