# iam

GitHub Actions **OIDC admin role** for the prod AWS account — the "CI may act as
admin in this account" trust layer, separate from the per-service deploy roles
in `envs/<tier>/`.

```
iam/
├── modules/oidc-role/   # trust policy + role + boundary
└── prod/                # prod AWS account
```

The `prod/` root has its own S3 backend and account credentials.

## Role

| | prod |
|---|---|
| Role | `github-actions-admin-prod` |
| Trusted subjects | `environment:production`, `refs/tags/v*` |
| Permissions | `AdministratorAccess` |
| Boundary | `*` |

Pinning the `production` GitHub Environment emits an `…:environment:production`
subject that overrides the git ref, so both the environment and the `v*` tag
subject are trusted. `v*` is a tag.

## Apply

Run with prod-account credentials.

```bash
# create the state bucket first (from repo root)
iac/scripts/bootstrap-tfstate.sh obsidion-tfstate-prod --account <PROD_ACCOUNT_ID>

cd iac/iam/prod
AWS_PROFILE=<prod-profile> terraform init && terraform apply
```

Wire the `oidc_role_arn` output into the repo's `AWS_DEPLOY_ROLE_PROD` secret
(used by `.github/workflows/deploy-prod.yml`).
