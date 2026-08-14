# accounts/nonprod

DNSSEC signing for `staging.zk.money` (`dnssec.tf`) + the three CI OIDC roles for the staging tier
(`oidc.tf`): `github-actions-staging` (deploy-only), `github-actions-infra-staging` (read-write
Terraform apply), and `github-actions-infra-staging-plan` (read-only Terraform plan), plus
`github-actions-desktop-publish-staging` (`desktop-publish-role.tf`) — not a Terraform credential
but the only writer of the staging desktop download bucket, assumed by `publish-desktop-cdn.yml` in
the `desktop-release` environment when the release being published is marked pre-release. Same
account/app rationale as prod (`iac/accounts/prod` vs the deployment roots): a small,
rarely-changing account/DNS/IAM-governance layer, separate from the large service layer in
`iac/deployment` (run as staging) and the download CDN in `iac/desktop-deployment` (ditto).

The infra-apply/plan roles' policies cover this root's state and both staging roots' — a resource's
ARN doesn't depend on which root's `*.tf` file declared it, so one shared pair of roles/policies
scoped by AWS service family + `local.name_prefix` (duplicated here from the backend-tier module's naming — trivial
string derivation) covers both without needing per-root roles. Two of this root's policy statements
are `Resource "*"` rather than scoped to a live ARN, because the referenced resource
(the address registry's CloudFront distribution, the CloudFront WAF ACL) lives in
the staging tier's state and both have AWS-assigned opaque IDs — no deterministic ARN pattern to build the way the
rest of this file's statements do, and no `terraform_remote_state` read either (see `oidc.tf`'s
comments on `oidc_address_registry` and the `Wafv2` statement).

## Apply

```sh
cd iac/accounts/nonprod
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars

terraform init
terraform apply -target=module.oidc -target=module.oidc_infra -target=module.oidc_infra_plan \
  -target=module.desktop_publish_oidc
terraform apply
```

After apply:

- Paste `terraform output oidc_role_arn` into GitHub Actions secret `AWS_DEPLOY_ROLE_STAGING`.
- Paste `terraform output oidc_infra_role_arn` into `AWS_DEPLOY_ROLE_STAGING_INFRA`.
- Paste `terraform output oidc_infra_plan_role_arn` into `AWS_DEPLOY_ROLE_STAGING_INFRA_PLAN`.
- Paste `terraform output desktop_publish_role_arn` into `AWS_DESKTOP_PUBLISH_ROLE_STAGING` on the
  `desktop-release` environment (see the runbook in `packages/web-wallet-desktop/README.md`).
- Once known, read `ens_anchor_zone_ds_record` and set `staging_subzone_ds_record` in
  `iac/accounts/prod`'s tfvars, then apply that root to publish the DS in the parent zone.
