# accounts/dev

Account-level setup for the dev AWS account: the `dev.zk.money` zone and the CI admin role. The dev app tier and dev campaign look the zone up by name and add their own records.

## At a glance

| | |
| --- | --- |
| Account | `537528034684` |
| Region | `eu-west-2` |
| Hosted zone | `dev.zk.money` (`prevent_destroy`, no DNSSEC) |
| State | `zkmoney-tfstate-dev` / `iac/envs/dev/accounts/terraform.tfstate` |
| Applied by | A workstation only. CI runs `fmt` and `validate` |

| Role | Trusted for | Used by |
| --- | --- | --- |
| `github-actions-admin-dev` (AdministratorAccess, 2 h sessions) | `environment:dev`, `environment:launch-campaign-dev` | `Deploy zkMoney` and `Deploy Launch Campaign (AWS)` for dev |

## Apply

This root reads the account's GitHub OIDC provider but does not create it; no Terraform manages it. On a brand-new account, create it by hand, then apply this root's zone alone with `-target=aws_route53_zone.service`.

```sh
cd iac/accounts/dev
AWS_PROFILE=zkmoney-dev terraform init
AWS_PROFILE=zkmoney-dev terraform plan
AWS_PROFILE=zkmoney-dev terraform apply
```

## After apply

| Output | Put it in |
| --- | --- |
| `admin_role_arn` | Secret `AWS_DEPLOY_ROLE_DEV` in GitHub environment `dev`, and variable `AWS_DEPLOY_ROLE_ARN` in `launch-campaign-dev` |
| `name_servers` | The `dev` NS record in the `zk.money` zone |

> [!NOTE]
> The `dev` NS delegation in `zk.money` is not in Terraform (`iac/accounts/prod/dns.tf` has no `dev` record). If this zone is ever recreated, update that record by hand in the prod account.

Next: [Stand up a tier](../../docs/stand-up-a-tier.md).
