# websites

One root for staging and production homepage hosting and production auth hosting. It composes the existing Apex and static-site modules. Account roots own hosted zones, DNSSEC, and CI roles. The app tier continues to own wildcard certificates and shared validation records.

| Environment | Profile | State bucket | State key |
| --- | --- | --- | --- |
| staging | `zkmoney-staging` | `obsidion-tfstate-staging` | `iac/envs/staging/websites/terraform.tfstate` |
| prod | `zkmoney-prod` | `obsidion-tfstate-prod` | `iac/envs/prod/websites/terraform.tfstate` |

`apex.tf` owns homepage hosting, redirects, donation pages, mobile associations, its certificate, and website DNS through `apex-tier`. `auth-web.tf` owns auth hosting, headers, and its CNAME through `static-site`. Auth reuses the existing production wildcard certificate and has no staging resources. SSM fact paths and publisher roles retain their existing names.

## State migration

Do not apply this root or `accounts/prod` until state ownership has been transferred. Freeze Terraform applies for the affected roots throughout the migration. Complete the existing marketing-role handoff first: the account root owns that role, and `module.site_publish` must already have been forgotten without destruction.

Keep a source checkout from before consolidation. Initialize its Apex, static-sites, and production account backends normally; save protected backups with `terraform state pull`. Use the same Terraform version throughout. Keep an untouched backup and a separate working copy of each snapshot. The production account state is in `obsidion-tfstate`, key `iac/envs/prod/core/terraform.tfstate`; website source states use the tier bucket and their previous `apex` and `static-sites` keys.

From an empty local directory without a backend configuration, use `terraform state mv -state=<source-copy> -state-out=websites.tfstate <source-address> <destination-address>` for the following entries. The destination is a new local state file. Production-only entries are absent on staging.

| Source state | Source address | Destination address |
| --- | --- | --- |
| Apex | `module.apex_tier` | unchanged |
| Apex | `aws_ssm_parameter.fact` | unchanged |
| Static-sites, prod | `module.auth_web[0]` | unchanged |
| Static-sites, prod | `aws_cloudfront_response_headers_policy.auth_web[0]` | unchanged |
| Static-sites, prod | `aws_ssm_parameter.auth_web_fact` | unchanged |
| Accounts, prod | `aws_route53_record.cname["auth"]` | `aws_route53_record.auth_web[0]` |

Verify each managed object exists in exactly one working snapshot. Data-source entries can be refreshed by their root. Initialize the new websites backend at the key above, confirming it has no pre-existing state. Push the combined snapshot there using `terraform state push`; then push each emptied source snapshot through its original backend, and the updated production account snapshot through its account backend. Keep applies frozen until every push succeeds. Do not edit state JSON or bypass lineage/serial checks with `-force`.

Require reviewed websites and production-account plans with no infrastructure additions, replacements, or deletions before resuming applies. Preserve the original snapshots and backend versions until acceptance. After migration, use only this root for website infrastructure.

## Apply

```sh
cd iac/websites
export AWS_PROFILE=zkmoney-staging TF_DATA_DIR=.terraform-staging
terraform init -lockfile=readonly -backend-config=bucket=obsidion-tfstate-staging \
  -backend-config=key=iac/envs/staging/websites/terraform.tfstate
terraform plan -var environment=staging -out=websites.tfplan
terraform apply websites.tfplan
```

Production uses its matching profile, bucket, state key, and `environment=prod`. CI formats and validates this root; infrastructure applies remain local.

## Environment setup

Site files are published separately: `Deploy Marketing Web` publishes marketing, and `Deploy Static Sites` publishes auth. Neither workflow runs Terraform. Staging marketing publishes from main automatically; production publication retains its existing human approval. The sites workflow remains a dispatch from main.

Publisher roles remain account-owned. Keep required reviewers and main-only branch rules on `marketing-production`, `marketing-staging`, `sites-production`, and `sites-staging`. Marketing uses `AWS_MARKETING_ROLE_ARN`; sites use `AWS_ROLE_ARN`. Existing SSM facts stay under `facts/apex/` and `facts/static-sites/auth-web/`, so publishing destinations do not change.
