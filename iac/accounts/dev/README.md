# accounts/dev

Account-level setup for the dev AWS account: the `dev.zk.money` and `plyg.zk.money` zones, the account-wide GitHub OIDC provider, and the account's CI roles. The dev app tier looks the zone up by name and adds its own records.

## At a glance

| | |
| --- | --- |
| Account | `537528034684` |
| Region | `eu-west-2` |
| Hosted zones | `dev.zk.money`, `plyg.zk.money` (`prevent_destroy`, no DNSSEC) |
| GitHub OIDC provider | `token.actions.githubusercontent.com` (`prevent_destroy`) |
| State | `zkmoney-tfstate-dev` / `iac/envs/dev/accounts/terraform.tfstate` |
| Applied by | A workstation only. CI runs `fmt` and `validate` |

| Role | Can do | Trusted for | Wired as |
| --- | --- | --- | --- |
| `github-actions-admin-dev` | AdministratorAccess, 2 h sessions | `environment:dev` | `AWS_DEPLOY_ROLE_DEV` secret in `dev` |
| `github-actions-admin-plyg` | AdministratorAccess, 2 h sessions | `environment:playground` | `AWS_DEPLOY_ROLE_PLYG` secret in `playground` |
| `github-actions-feature-config-dev` | Publish `features/v6/current.json`, read two config-store facts, invalidate dev distributions | `environment:cdn-dev` | `AWS_ROLE_ARN` secret in `cdn-dev` |
| `github-actions-preview-dev` | Publish and delete `previews/*` in `obsidion-dev-web-wallet`, read four wallet facts | `environment:preview-deployments` | `AWS_PREVIEW_ROLE_ARN_DEV` variable in `preview-deployments` |
| `github-actions-static-sites-dev` | Publish the flow docs, read their hosting facts, invalidate dev distributions | `environment:sites-dev` | `AWS_ROLE_ARN` variable in `sites-dev` |
| `github-actions-oxide-periphery-dev`, `github-actions-oxide-periphery-devnext` | AdministratorAccess, 2 h sessions | `environment:oxide-periphery-dev`, `environment:oxide-periphery-devnext` | `AWS_DEPLOYMENT_ROLE_ARN` variable in each ([Oxide periphery](../../oxide-periphery/README.md#set-up-the-github-environment)) |

## Apply

This root owns the account's GitHub OIDC provider. The provider retains its `component=launch-campaign` tag and is already tracked in this root's state. Role and boundary address changes use `moved` blocks to preserve the existing AWS resources.

Keep plans and applies targeted while the `ci_cache` resources in dev state are absent from main. During the address migration, target both the source and destination addresses so Terraform includes every move.

```sh
cd iac/accounts/dev
AWS_PROFILE=zkmoney-dev terraform init -lockfile=readonly
AWS_PROFILE=zkmoney-dev terraform plan -target=module.admin -target=module.deploy -target=module.plyg_deploy_role -target=module.playground -target=aws_iam_policy.admin_boundary -target=aws_iam_policy.deploy_boundary -target=module.feature_config_publish -target=module.oxide_periphery_deploy -target=module.preview -target=module.static_sites
AWS_PROFILE=zkmoney-dev terraform apply -target=module.admin -target=module.deploy -target=module.plyg_deploy_role -target=module.playground -target=aws_iam_policy.admin_boundary -target=aws_iam_policy.deploy_boundary -target=module.feature_config_publish -target=module.oxide_periphery_deploy -target=module.preview -target=module.static_sites
```

## After apply

| Output | Put it in |
| --- | --- |
| `deploy_role_arn` | Secret `AWS_DEPLOY_ROLE_DEV` in GitHub environment `dev` |
| `name_servers` | The `dev` NS record in the `zk.money` zone |
| `playground_role_arn` | Secret `AWS_DEPLOY_ROLE_PLYG` in GitHub environment `playground` |
| `plyg_name_servers` | The `plyg` NS record in the `zk.money` zone |
| `feature_config_publish_role_arn` | Secret `AWS_ROLE_ARN` in GitHub environment `cdn-dev` |
| `preview_role_arn` | Variable `AWS_PREVIEW_ROLE_ARN_DEV` in GitHub environment `preview-deployments` |
| `static_sites_role_arn` | Variable `AWS_ROLE_ARN` in GitHub environment `sites-dev`. Restrict the environment to `main` first |
| `oxide_periphery_deploy_role_arns` | Variable `AWS_DEPLOYMENT_ROLE_ARN` in GitHub environments `oxide-periphery-dev` and `oxide-periphery-devnext` |

> [!NOTE]
> The `dev` NS delegation in `zk.money` is not in Terraform (`iac/accounts/prod/dns.tf` has no `dev` record). If this zone is ever recreated, update that record by hand in the prod account.

Next: [Stand up a tier](../../docs/stand-up-a-tier.md).
