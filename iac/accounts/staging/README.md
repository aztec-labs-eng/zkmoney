# accounts/staging

DNSSEC signing for `staging.zk.money` (`dnssec.tf`), the staging tier's two CI OIDC roles
(`oidc.tf`), and the global Noir build cache (`noir-cache.tf`). Account/DNS/IAM governance for the
Non-Production account, separate from the service layer in `iac/deployment`.

## The two roles

Split on whether a pull request can assume them.

- **`github-actions-admin-staging`** — `AdministratorAccess` plus a no-op `AllowAll` permissions
  boundary, trust `environment:staging`. Every credentialed staging job runs under it: terraform
  apply, backend deploy, contracts deploy, config-profile publish, `add_aud`. It is gated by the
  `staging` environment's deployment branch policy (repo settings, not IaC) and CODEOWNERS on
  `/iac/`. `max_session_duration` is 2h, which the contracts deploy needs to restore, update and
  publish one registry slot under one credential set.
- **`github-actions-plan-staging`** — 21 enumerated read statements scoped by AWS service family to
  what `iac/deployment` touches as staging, trust plain `pull_request`. An `environment:` would
  replace that subject and break the assume, so the plan job carries none.

The plan policy covers the staging tier only; this root's own resources are absent from it. Two
statements are `Resource "*"` rather than a live ARN because the resource has an AWS-assigned opaque
id and lives in the tier's state with no `terraform_remote_state` read into it. It carries
`s3:PutObject`/`DeleteObject` on the state prefix despite being read-only: S3-native locking writes
a sibling `terraform.tfstate.tflock` that plan cannot acquire otherwise.

The plan role can read `obsidion-tfstate-staging`, which holds seeded SecureString values while the
staging tier runs `create_secret_parameters = true`.

## The Noir build cache

`noir-cache.tf` — one S3 bucket plus three more OIDC roles, backing
`.github/scripts/noir-cache.mjs` and `nargo-seed.mjs`. GitHub's cache is scoped to a branch, so the
same key is stored once per ref; this store is addressed by content hash and shared across all of
them.

Two pools, split in IAM rather than by convention:

- **`github-actions-noir-cache-write-staging`** — trust `refs/heads/next`. The only writer of
  `trusted/`.
- **`github-actions-noir-cache-pr-staging`** — trust `pull_request`. Reads `trusted/`, reads and
  writes `pr/<number>/`, explicitly denied `PutObject` on `trusted/`.
- **`github-actions-noir-cache-read-staging`** — trust `refs/heads/main` and `environment:*`.
  Reads `trusted/` and is explicitly denied `GetObject` on `pr/*`, so nothing a pull request
  compiled can reach a deploy.

No role may delete: expiry belongs to the lifecycle rules (14 days for `pr/`, 180 for `trusted/`),
so a compromised job cannot evict the warm pool to force rebuilds. The bucket is unversioned
because every key is a content hash.

`.github/scripts/noir-cache-role.sh` picks the role from the run's ref, and emits nothing when the
secrets or the repository variable are unset — CI then falls back to the runner-local store, so
this can be applied after the workflows land.

## Apply

From a workstation — this root has no CI job. A change that widens either role must be applied
before the PR that needs it merges, or the `iac/deployment` job fails with `AccessDenied`.

```sh
cd iac/accounts/staging
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars

terraform init
terraform apply -target=module.admin -target=module.plan
terraform apply
```

After apply:

- `terraform output admin_role_arn` → the **`staging` environment** secret
  `AWS_DEPLOY_ROLE_STAGING`.
- `terraform output plan_role_arn` → the **repository** secret `AWS_DEPLOY_ROLE_STAGING_INFRA_PLAN`,
  repo-level because the plan job carries no environment.
- `terraform output noir_cache_bucket` → the **repository variable** `NOIR_CACHE_BUCKET`.
- `terraform output noir_cache_write_role_arn` / `noir_cache_pr_role_arn` /
  `noir_cache_read_role_arn` → the **repository** secrets `AWS_NOIR_CACHE_WRITE_ROLE`,
  `AWS_NOIR_CACHE_PR_ROLE`, `AWS_NOIR_CACHE_READ_ROLE`. All four are needed before the S3 tier
  switches on; until then CI uses the runner-local store and nothing breaks.
- Once known, read `ens_anchor_zone_ds_record` and set `staging_subzone_ds_record` in
  `iac/accounts/prod`'s tfvars, then apply that root to publish the DS in the parent zone.
