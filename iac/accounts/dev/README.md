# accounts/dev

Account-level setup for the dev AWS account: the `dev.zk.money` and `plyg.zk.money` zones, the account-wide GitHub OIDC provider, and separate dev and playground CI deployment roles. The dev app tier looks the zone up by name and adds its own records.

## At a glance

| | |
| --- | --- |
| Account | `537528034684` |
| Region | `eu-west-2` |
| Hosted zones | `dev.zk.money`, `plyg.zk.money` (`prevent_destroy`, no DNSSEC) |
| GitHub OIDC provider | `token.actions.githubusercontent.com` (`prevent_destroy`) |
| CI cache | Private encrypted S3 bucket, scoped reader/writer roles, 14-day result/artifact retention |
| State | `zkmoney-tfstate-dev` / `iac/envs/dev/accounts/terraform.tfstate` |
| Applied by | A workstation only. CI runs `fmt` and `validate` |

| Role | Trusted for | Used by |
| --- | --- | --- |
| `github-actions-admin-dev` (AdministratorAccess, 2 h sessions) | `environment:dev`, `environment:launch-campaign-dev` | `Deploy zkMoney` and `Deploy Launch Campaign (AWS)` for dev |
| `github-actions-admin-plyg` (AdministratorAccess, 2 h sessions) | `environment:playground` | `Deploy Playground` and `Deploy Playground Shared` |
| `github-actions-ci-cache-reader` | This repository's PR and branch subjects | CI cache reads |
| `github-actions-ci-cache-writer` | Branch subjects `main`, `next`, `alpha` | CI cache publication |

## Apply

This root owns the account's GitHub OIDC provider. The provider retains its `component=launch-campaign` tag so state adoption does not change AWS resources. The import block adopts the existing provider at its account ARN; the live provider is already tracked in this root's state.

```sh
cd iac/accounts/dev
AWS_PROFILE=zkmoney-dev terraform init
AWS_PROFILE=zkmoney-dev terraform plan
AWS_PROFILE=zkmoney-dev terraform apply
```

## After apply

The `ci_cache_repository_variables` output supplies the cache URL, region, role ARNs, and initial `observe` mode. Set these as repository variables, then set `CI_CACHE_CONTEXT` to the immutable runner/toolchain/fixture revision. Run protected-branch CI in observe mode and verify planner/worker keys and publication before enabling `reuse`. See [CI result reuse](../../../docs/conventions/ci-cache.md).

Production release workflows do not consume this CI result/artifact cache. Its roles exclude release-tag and production-environment subjects. Failure markers have no expiration rule; the two 14-day rules cover only `results/` and `artifacts/`.

| Output | Put it in |
| --- | --- |
| `admin_role_arn` | Secret `AWS_DEPLOY_ROLE_DEV` in GitHub environment `dev`, and variable `AWS_DEPLOY_ROLE_ARN` in `launch-campaign-dev` |
| `name_servers` | The `dev` NS record in the `zk.money` zone |
| `plyg_deploy_role_arn` | Secret `AWS_DEPLOY_ROLE_PLYG` in GitHub environment `playground` |
| `plyg_name_servers` | The `plyg` NS record in the `zk.money` zone |

> [!NOTE]
> The `dev` NS delegation in `zk.money` is not in Terraform (`iac/accounts/prod/dns.tf` has no `dev` record). If this zone is ever recreated, update that record by hand in the prod account.

Next: [Stand up a tier](../../docs/stand-up-a-tier.md).
