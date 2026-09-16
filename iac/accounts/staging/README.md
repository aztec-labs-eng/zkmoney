# accounts/staging

The `staging.zk.money` hosted zone and its account-level records (`dns.tf`), its DNSSEC signing
(`dnssec.tf`), the unsigned `preview.zk.money` zone that hosts prod-backed wallet previews
(`preview-zone.tf`), and the staging tier's two CI OIDC roles (`oidc.tf`). Account/DNS/IAM governance for
the Non-Production account, separate from the service layer in `iac/zkmoney-app`.

Other roots write their own hostnames into the zone after looking it up by name: `iac/zkmoney-app`
(the app tier) and `iac/launch-campaign` (the campaign). A record that belongs to no
service goes in `dns.tf`'s record maps. `download.staging.zk.money` is one: a CNAME to the
`desktop-download-web` Vercel project, which also needs the domain attached to its `staging` custom
environment so `next` deploys land on it. A custom domain doesn't lift Vercel's SSO gate; relax
deployment protection for that environment if the page should open without a Vercel account.

## The two roles

Split on whether a pull request can assume them.

- **`github-actions-admin-staging`** — `AdministratorAccess` plus a no-op `AllowAll` permissions
  boundary, trust `environment:staging`. Every credentialed staging job runs under it: terraform
  apply, backend deploy, contracts deploy, config-profile publish, `add_aud`. It is gated by the
  `staging` environment's deployment branch policy (repo settings, not IaC) and CODEOWNERS on
  `/iac/`. `max_session_duration` is 2h, which the contracts deploy needs to restore, update and
  publish one registry slot under one credential set.
- **`github-actions-plan-staging`** — 21 enumerated read statements scoped by AWS service family to
  what `iac/zkmoney-app` touches as staging, trust plain `pull_request`. An `environment:` would
  replace that subject and break the assume, so the plan job carries none.

The plan policy covers the staging tier only; this root's own resources are absent from it. Two
statements are `Resource "*"` rather than a live ARN because the resource has an AWS-assigned opaque
id and lives in the tier's state with no `terraform_remote_state` read into it. It carries
`s3:PutObject`/`DeleteObject` on the state prefix despite being read-only: S3-native locking writes
a sibling `terraform.tfstate.tflock` that plan cannot acquire otherwise.

The plan role can read `obsidion-tfstate-staging`, which holds seeded SecureString values while the
staging tier runs `create_secret_parameters = true`.

## Apply

From a workstation — this root has no CI job. A change that widens either role must be applied
before the PR that needs it merges, or the `iac/zkmoney-app` job fails with `AccessDenied`.

```sh
cd iac/accounts/staging
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars

terraform init
terraform apply -target=module.admin -target=module.plan
terraform apply
```

After apply:

- `terraform output admin_role_arn` → the **`staging` environment** secret
  `AWS_DEPLOY_ROLE_STAGING`.
- `terraform output plan_role_arn` → the **repository** secret `AWS_DEPLOY_ROLE_STAGING_INFRA_PLAN`,
  repo-level because the plan job carries no environment.
- Once known, read `ens_anchor_zone_ds_record` and set `staging_subzone_ds_record` in
  `iac/accounts/prod`'s tfvars, then apply that root to publish the DS in the parent zone.
- `terraform output preview_zone_name_servers` must match the `preview` NS set pinned in
  `iac/accounts/prod/dns.tf`; apply that root to delegate `preview.zk.money` here. The staging tier's
  preview certificate validates inside this zone, so the delegation must resolve before
  `iac/zkmoney-app` is applied.
