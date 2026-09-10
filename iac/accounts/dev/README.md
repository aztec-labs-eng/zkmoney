# accounts/dev

Account setup for the dev account (537528034684): the `dev.zk.money` hosted zone (`dns.tf`) and the
tier's CI deploy role (`oidc.tf`). No DNSSEC — the parent `zk.money` zone carries only the NS
delegation, no DS record. Service roots add their own hostnames by looking the zone up by name.

The account also hosts the launch campaign's dev environment (`iac/launch-campaign`), which owns the
GitHub OIDC provider this root looks up and keeps its own narrow `launch-campaign-ci-deploy-dev`
role.

## Apply

From a workstation — this root has no CI job.

```sh
cd iac/accounts/dev
AWS_PROFILE=zkmoney-dev terraform init
AWS_PROFILE=zkmoney-dev terraform apply
```

Then paste `admin_role_arn` into the GitHub `dev` environment secret `AWS_DEPLOY_ROLE_DEV`.

The zone is delegated by the `dev` NS record set in `iac/accounts/prod/dns.tf`. If the zone is ever
recreated, update that record set from the `name_servers` output.
