# accounts/dev

The `dev.zk.money` hosted zone (`dns.tf`) and GitHub OIDC admin role (`oidc.tf`) for account 537528034684. The app tier and launch campaign use this account; service roots add hostnames by looking up the zone. The existing GitHub OIDC provider is owned by `iac/launch-campaign`, so apply that root before adding the admin role here.

## Apply

From a workstation — this root has no CI job.

```sh
cd iac/accounts/dev
AWS_PROFILE=zkmoney-dev terraform init
AWS_PROFILE=zkmoney-dev terraform apply
```

Set the resulting `admin_role_arn` as `AWS_DEPLOY_ROLE_DEV` in GitHub's `dev` environment and `AWS_DEPLOY_ROLE_ARN` in `launch-campaign-dev`. The branch deployment procedures are in [docs/deploy-dev-tier.md](../../../docs/deploy-dev-tier.md) and [docs/deploy-dev-campaign.md](../../../docs/deploy-dev-campaign.md).

The zone is delegated by the `dev` NS record set in `iac/accounts/prod/dns.tf`. If the zone is ever
recreated, update that record set from the `name_servers` output.
