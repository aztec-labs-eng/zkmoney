# accounts/staging

Account-level setup for the staging AWS account: the `staging.zk.money` and `preview.zk.money` zones, DNSSEC, and the staging CI roles. Service records belong to the app roots, which look the zones up by name.

## At a glance

| | |
| --- | --- |
| Account | `482881544723` |
| Region | `eu-west-2`, plus `us-east-1` for the DNSSEC key |
| Hosted zones | `staging.zk.money` (DNSSEC signed), `preview.zk.money` (unsigned, for prod-backed previews). Both `prevent_destroy` |
| DNSSEC | KSK `staging-zk-money-ksk`, KMS key `alias/dnssec/staging-zk-money` (`us-east-1`) |
| Records owned here | `download` and `docs` CNAMEs to Vercel; `_ens` TXT anchor |
| State | `obsidion-tfstate-staging` / `iac/envs/staging/core/terraform.tfstate` |
| Applied by | A workstation only. CI runs `fmt` and `validate` |

| Role | Can do | Trusted for | Wired as |
| --- | --- | --- | --- |
| `github-actions-admin-staging` | AdministratorAccess, 2 h sessions | `environment:staging` | Secret `AWS_DEPLOY_ROLE_STAGING` in env `staging` |
| `github-actions-plan-staging` | Read-only plan of `iac/zkmoney-app` as staging (`infra_plan_role.tf`) | `pull_request` | Repository secret `AWS_DEPLOY_ROLE_STAGING_INFRA_PLAN` |
| `github-actions-preview-staging` | Publish and clean up `previews/*` in the two wallet buckets and staging apex, read nine hosting facts, invalidate staging distributions | `environment:preview-deployments` | `AWS_PREVIEW_ROLE_ARN` variable in `preview-deployments` |
| `github-actions-marketing-web-staging` | Publish the canonical staging apex site, read two hosting facts, invalidate staging distributions | `environment:marketing-staging` | `AWS_MARKETING_ROLE_ARN` variable in `marketing-staging` |
| `github-actions-static-sites-staging` | Publish the staging websites (apex, download and docs), read their hosting facts, invalidate staging distributions | `environment:sites-staging` | `AWS_ROLE_ARN` variable in `sites-staging` |
| `github-actions-maintenance-staging` | Swap wallet pages, read two hosting facts, invalidate staging distributions | `environment:maintenance-staging` | `AWS_MAINTENANCE_ROLE_ARN` variable in `maintenance-staging` |
| `github-actions-feature-config-staging` | Publish `features/v6/current.json`, read two config-store facts, invalidate staging distributions | `environment:cdn-staging` | `AWS_ROLE_ARN` secret in `cdn-staging` |
| `github-actions-oxide-periphery-staging` | AdministratorAccess, 2 h sessions | `environment:oxide-periphery-staging` | `AWS_DEPLOYMENT_ROLE_ARN` variable in `oxide-periphery-staging` ([Oxide periphery](../../oxide-periphery/README.md#set-up-the-github-environment)) |

The plan role can be assumed by any pull request, so it is read-only. Its plan runs without the state lock, and it reads only the `facts/` parameters; explicit denies block secret reads and state writes. It carries no environment: an `environment:` claim would replace the `pull_request` subject and break the trust.

## Apply

Follow the [maintenance role cutover](../../docs/operations.md#maintenance-role-cutover) before merging the workflow change. Preserve existing environment protections; this migration adds none.

Before applying the feature-config publisher role, restrict the `cdn-staging` GitHub environment to `main`.

Before applying the preview role, restrict the `preview-deployments` GitHub environment to `main`.

Before applying the marketing role, restrict the `marketing-staging` GitHub environment to `main`. Provision the role and environment variable before merging a workflow change that triggers staging publication.

Before applying the static-sites role, restrict the `sites-staging` GitHub environment to `main`.

```sh
cd iac/accounts/staging
cp terraform.tfvars.example terraform.tfvars      # first time only; then edit it
AWS_PROFILE=zkmoney-staging terraform init -lockfile=readonly
AWS_PROFILE=zkmoney-staging terraform apply -target=module.deploy -target=module.plan   # first time only
AWS_PROFILE=zkmoney-staging terraform apply
```

> [!IMPORTANT]
> CI never applies this root. If a PR needs a CI role to have more permissions, apply the role change here before that PR merges, or its CI job fails with `AccessDenied`. Nothing checks the live roles against this code, so drift shows up only as a CI failure.

## After apply

| Output | Do this |
| --- | --- |
| `deploy_role_arn` | Set secret `AWS_DEPLOY_ROLE_STAGING` (env `staging`) |
| `plan_role_arn` | Set repository secret `AWS_DEPLOY_ROLE_STAGING_INFRA_PLAN` |
| `preview_role_arn` | Set variable `AWS_PREVIEW_ROLE_ARN` in GitHub environment `preview-deployments` |
| `marketing_role_arn` | Set variable `AWS_MARKETING_ROLE_ARN` in GitHub environment `marketing-staging` |
| `static_sites_role_arn` | Set variable `AWS_ROLE_ARN` in GitHub environment `sites-staging` |
| `maintenance_role_arn` | Set variable `AWS_MAINTENANCE_ROLE_ARN` in GitHub environment `maintenance-staging` |
| `feature_config_publish_role_arn` | Set secret `AWS_ROLE_ARN` in GitHub environment `cdn-staging` |
| `oxide_periphery_deploy_role_arns` | Set variable `AWS_DEPLOYMENT_ROLE_ARN` in GitHub environment `oxide-periphery-staging` |
| `preview_zone_name_servers` | Must match the `preview` NS record in `iac/accounts/prod/dns.tf`. Update and apply prod before applying `iac/zkmoney-app` as staging (its preview certificate validates in this zone) |
| `ens_anchor_zone_ds_record` | The DS record for `staging.zk.money`. It is hard-coded in `iac/accounts/prod/dns.tf`; if it changes, edit it there and apply prod. Publish it only while prod serves this zone's NS delegation |

The `_ens` TXT record value comes from `ens_anchor_owner_address` in `terraform.tfvars`: the staging deployer's address. Derive it with `cast wallet address`; never put the key itself in tfvars.

## Add a DNS record

Records that belong to a service go in that service's root. A record that belongs to no service (such as `download`, a Vercel project) goes in `dns.tf`'s record maps. A custom domain on Vercel does not lift Vercel's SSO gate; relax deployment protection on the Vercel environment if the page must open without a Vercel account.
