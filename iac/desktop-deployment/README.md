# iac/desktop-deployment

**One root, two tiers.** The public download CDN for the Electron desktop wallet: an S3 bucket behind CloudFront at `dl.<zone>`, plus that host's us-east-1 ACM cert and its Route53 alias records. Every resource definition lives in `iac/modules/desktop-downloads`; this root is the instantiation. Which tier a run shapes is a single runtime flag, `-var environment=staging|prod` — it picks the account, the zone (`zk.money` / `staging.zk.money`) and the bucket name, and nothing else differs.

Separate from `iac/deployment` because the CDN shares nothing with the backend tier — no VPC, ALB, RDS or container — and a release publish must not wait on, or risk, a backend apply. Nothing is enabled by a flag here: a dedicated root is "enabled" by being applied.

State stays split: one S3 backend per tier, injected at init (`iac/envs/<env>/desktop/terraform.tfstate` in that tier's state bucket). A wrong pairing of flag vs credentials/backend dies before planning — `environment.tf` postconditions the caller account against the flagged environment's account id.

## Who writes to the bucket

Terraform creates it; only `.github/workflows/publish-desktop-cdn.yml` ever puts objects in it, under `desktop/`. A **full** GitHub release syncs to prod, a **pre-release** to staging. The workflow assumes a narrow publish role defined in the matching account root (`iac/accounts/prod/desktop-publish-role.tf`, `iac/accounts/nonprod/desktop-publish-role.tf`) — the roots that hold every CI OIDC role; this root defines no IAM. Those roles reach the bucket by its deterministic name, not by a cross-root state read, so their `desktop_downloads_bucket_name` must match what this root resolves.

## Invocation

Local plans keep the two tiers' `.terraform` dirs apart with `TF_DATA_DIR` (gitignored):

```sh
cd iac/desktop-deployment

# staging
TF_DATA_DIR=.terraform-staging terraform init \
  -backend-config=bucket=obsidion-tfstate-staging \
  -backend-config=key=iac/envs/staging/desktop/terraform.tfstate
TF_DATA_DIR=.terraform-staging terraform plan -var environment=staging

# prod (prod-account credentials)
TF_DATA_DIR=.terraform-prod terraform init \
  -backend-config=bucket=obsidion-tfstate-prod \
  -backend-config=key=iac/envs/prod/desktop/terraform.tfstate
TF_DATA_DIR=.terraform-prod terraform plan -var environment=prod
```

CI does the same via `.github/scripts/tf-apply.sh` / `tf-plan.sh` (the job id → root + environment + state key mapping is `tf-root.sh`): `plan-staging-desktop` on a PR, `apply-staging-desktop` on a merge to `next`, `apply-prod-desktop` by dispatch from `main`'s tip only.

## Bring-up

Single apply, no ordering constraints within the root — the bucket is empty until a release is published, and the ACM validation records are created here too. One ordering constraint outside it: the staging CI roles reach this root's bucket and state key by name (`iac/accounts/nonprod/oidc.tf`), so `accounts/nonprod` must be applied before `plan-staging-desktop` / `apply-staging-desktop` can authenticate. Prod's apply role is account-admin and needs nothing. The full one-time enablement sequence (both tiers, the GitHub environment, the publish settings) is the runbook in `packages/web-wallet-desktop/README.md`.

Outputs feed GitHub Actions settings: `desktop_downloads_bucket`, `desktop_downloads_distribution_id`, `desktop_downloads_base_url`. The distribution id also goes back into the account root's `desktop_downloads_distribution_id` tfvar to narrow the publish role's invalidation grant.
