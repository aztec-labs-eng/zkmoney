# accounts/dev

The `dev.zk.money` hosted zone (`dns.tf`). Account setup for the dev account (537528034684), which
otherwise hosts only the launch campaign's dev environment (`iac/launch-campaign`): no DNSSEC, no CI
roles. Service roots add their own hostnames by looking the zone up by name.

## Apply

From a workstation — this root has no CI job.

```sh
cd iac/accounts/dev
AWS_PROFILE=zkmoney-dev terraform init
AWS_PROFILE=zkmoney-dev terraform apply
```

The zone is delegated by the `dev` NS record set in `iac/accounts/prod/dns.tf`. If the zone is ever
recreated, update that record set from the `name_servers` output.
