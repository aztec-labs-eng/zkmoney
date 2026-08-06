# envs/staging/core

DNSSEC signing for `staging.zk.money` (`dnssec.tf`) + the three CI OIDC roles for the staging tier
(`oidc.tf`): `github-actions-staging` (deploy-only), `github-actions-infra-staging` (read-write
Terraform apply), and `github-actions-infra-staging-plan` (read-only Terraform plan). Split out of
the former `iac/envs/staging` monolithic root — same core/app rationale as `iac/envs/prod/{core,app}`
(small, rarely-changing account/DNS/IAM-governance layer, separate from the large service layer in
`../app`), reversed direction.

The infra-apply/plan roles' policies cover **both** this root's state and `../app`'s — a resource's
ARN doesn't depend on which root's `*.tf` file declared it, so one shared pair of roles/policies
scoped by AWS service family + `local.name_prefix` (duplicated here from `../app`'s locals — trivial
string derivation) covers both without needing per-root roles. Two of this root's policy statements
are `Resource "*"` rather than scoped to a live ARN, because the referenced resource
(`module.address_registry`'s CloudFront distribution, `module.waf_cloudfront`'s ACL) lives in
`../app` and both have AWS-assigned opaque IDs — no deterministic ARN pattern to build the way the
rest of this file's statements do, and no `terraform_remote_state` read either (see `oidc.tf`'s
comments on `oidc_address_registry` and the `Wafv2` statement).

## Apply

```sh
cd iac/envs/staging/core
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars

terraform init
terraform apply -target=module.oidc -target=module.oidc_infra -target=module.oidc_infra_plan
terraform apply
```

After apply:

- Paste `terraform output oidc_role_arn` into GitHub Actions secret `AWS_DEPLOY_ROLE_STAGING`.
- Paste `terraform output oidc_infra_role_arn` into `AWS_DEPLOY_ROLE_STAGING_INFRA`.
- Paste `terraform output oidc_infra_plan_role_arn` into `AWS_DEPLOY_ROLE_STAGING_INFRA_PLAN`.
- Once known, read `ens_anchor_zone_ds_record` and set `staging_subzone_ds_record` in
  `iac/envs/prod/core`'s tfvars, then apply that root to publish the DS in the parent zone.
