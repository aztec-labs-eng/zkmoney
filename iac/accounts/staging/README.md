# accounts/staging

The `staging.zk.money` hosted zone and its account-level records (`dns.tf`), its DNSSEC signing
(`dnssec.tf`), the unsigned `preview.zk.money` zone that hosts prod-backed wallet previews
(`preview-zone.tf`), the staging tier's two CI OIDC roles (`oidc.tf`), and the cloud-console repository's
deployment authority (`cloud-console.tf`, off by default). Account/DNS/IAM governance for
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

## cloud-console deployment authority

`cloud-console.tf` lets the separate `aztec-labs-eng/cloud-console` repository apply its own Terraform root (`infra/console`) in this account. That repository cannot create the role it runs as, so this root creates it. With `cloud_console = null`, the default, the file creates nothing and this root's plan is unchanged. The policies are defined in `cloud-console.tf`.

| Role | Trusted `sub` | Used by |
| --- | --- | --- |
| `github-actions-cloud-console-plan` | `<prefix>:pull_request` | pull-request plan, with `-lock=false` |
| `github-actions-cloud-console-deploy` | `<prefix>:environment:cloud-console` | pre-apply checks, plan and apply of `infra/console` |
| `github-actions-cloud-console-publish` | `<prefix>:environment:cloud-console-publish` | image push to the `cloud-console` ECR repository |

`<prefix>` is `repo:aztec-labs-eng@278675722/cloud-console@1385837775`, the immutable prefix that `GET /repos/aztec-labs-eng/cloud-console/actions/oidc/customization/sub` reports. Tokens do not match the name-only form `repo:aztec-labs-eng/cloud-console`. The audience is `sts.amazonaws.com`, and each role trusts exactly one subject.

State is in the versioned bucket `cloud-console-tfstate-<account-id>`, key `infra/console/terraform.tfstate`, encrypted with the key `alias/cloud-console-tfstate` and locked by the S3 lockfile. Only the deploy role writes state and the lock. The bucket and key have `prevent_destroy`, so setting `cloud_console` back to null fails the plan instead of deleting console state.

### What `infra/console` must follow

The deploy policies depend on these conventions:

- Resource names start with `cloud-console`: ECR repository `cloud-console`, ECS cluster `cloud-console`, task families `cloud-console-*`, ALB `cloud-console`, target groups `cloud-console-*`, table `cloud-console-oauth-transactions`, log groups `/ecs/cloud-console-*`, IAM roles `cloud-console-*`.
- The provider sets the default tag `project = "cloud-console"`. Security groups and their rules are scoped by it.
- The account owner creates the CloudFront distribution and the service's scalable target (step 5 below). Creating either with tags also needs the service's `TagResource`, and IAM has no condition key that limits that to a new resource or to the console's ECS service. The console roles can therefore create neither. They reach only the distribution and scalable target recorded in `cloud_console`, and have no other CloudFront or Application Auto Scaling access except `application-autoscaling:Describe*`.
- Every IAM role carries the permissions boundary from `terraform output cloud_console` and uses inline policies only. The deploy role can create, change or delete a `cloud-console-*` role only when the role has that boundary, and cannot attach managed policies. The boundary allows `sts:AssumeRole` only on `reader_role_arns`, so list both the staging and the prod reader role there: AWS applies the boundary even when the reader role is in the same account.
- Task definitions set `skip_destroy = true`. `ecs:DeregisterTaskDefinition` has no resource type, so the deploy role does not have it.
- CloudFront uses AWS-managed cache and origin-request policies, and certificates are inputs. The deploy role has no CloudFront policy or ACM write access. The certificate owner requests the two certificates in this account (`eu-west-2` for the ALB, `us-east-1` for CloudFront), and their DNS validation records go in the zone's own Terraform root. Both must be issued before step 5, because the distribution and the ALB listener use them.
- `cloud_console.dns_mode` must match `dns_mode` in `infra/console`. The console's zone is in the production account, so the console uses `external`: the zone's own Terraform root writes the console's DNS records, `route53_zone_id` and `host` are omitted, and the console roles have no Route 53 access. `managed`, the default, is for a zone in this account: Route 53 changes are then limited to A and AAAA records of `cloud_console.host` in `cloud_console.route53_zone_id`. The zone is referenced by id; neither role can list hosted zones.
- The replay table uses DynamoDB's AWS-owned key. With another key the provider calls `kms:DescribeKey`, which no role has.
- The pull-request plan job runs without an `environment:`. An environment replaces the `pull_request` subject, and the plan role would refuse the token.
- The deploy role may read the five central parameters without decryption, to check that the manifest's versions exist. It never gets `kms:Decrypt` for them.

### Enable and hand off

1. Before enabling, a read-only inventory of this account must confirm that no wallet listener rule carries an origin-gate header (see "Remaining authority and limits"). Then set `cloud_console` in `terraform.tfvars` with verified values: the console VPC, `dns_mode = "external"` without a zone or host, and the reader role ARNs once those roles exist. Leave `distribution_id` and `scalable_target_arn` unset until step 6.
2. Plan and apply this root from a workstation with administrator credentials, as for the rest of this root. Review that the plan adds only `cloud_console` resources.
3. `terraform output cloud_console` gives the role ARNs, subjects, audience, backend settings and boundary ARN. The console workflows build the role ARNs from the fixed names `arn:aws:iam::<account-id>:role/github-actions-cloud-console-<plan|deploy|publish>`; compare them with the output. The backend settings go in `infra/console/backend.hcl`.
4. Before a workflow uses a role, configure the GitHub environments in the console repository: `cloud-console` with required reviewers and a `main`-only deployment branch policy, and `cloud-console-publish` with a `main`-only deployment branch policy. These are repository settings, not Terraform.
5. With the same administrator credentials, create the two resources the console roles cannot. In a checkout of the console repository's reviewed `main`, in `infra/console` after `terraform init -backend-config=backend.hcl`:

   ```sh
   terraform apply \
     -target=module.console.module.edge.aws_cloudfront_distribution.this \
     -target=module.console.module.service.aws_appautoscaling_target.this
   ```

   Terraform also creates what they depend on and records all of it in the console state, so nothing is imported later. Under the disabled manifest of the console's zero-task bootstrap, the service starts no task. Review that the plan creates only console resources.
6. Record them in `cloud_console`: `distribution_id` is `terraform output -raw distribution_id` in `infra/console`, and `scalable_target_arn` is the `arn` in `terraform state show module.console.module.service.aws_appautoscaling_target.this`. Plan and apply this root; the plan must change only `aws_iam_policy.cloud_console["read"]`, `["deploy_runtime"]` and `["deploy_network"]`. Until then, a console plan that refreshes either resource fails.
7. The console deployment workflow applies the rest. Replacing the distribution or the scalable target repeats steps 5 and 6: the deploy role can delete them but cannot create new ones.
8. After step 5, the administrator reads `terraform output -json dns` in `infra/console` and gives the host, the distribution domain (`alias_name`) and `ipv6_enabled` to the production DNS owner, who usually cannot read the console state. The production DNS owner adds the host, relative to the zone, with that domain to `a_alias_records` and, when `ipv6_enabled` is true, `aaaa_alias_records` in `iac/accounts/prod/dns.tf`, and applies that root (see [its README](../prod/README.md#cloud-console-dns)). The host must resolve to the distribution before the console manifest enables tasks: the enabled deployment's edge check connects to it. A replaced distribution has a new domain, and the records must be updated to match.

### Reader role ARNs

The console runs in this account, so the boundary's `AssumeReaderRoles` statement, built from `cloud_console.reader_role_arns`, lists the reader roles of both tiers, including the production reader in account `478111025638`. The expected ARNs are:

- `arn:aws:iam::482881544723:role/obsidion-staging-cloud-console-reader`
- `arn:aws:iam::478111025638:role/obsidion-prod-cloud-console-reader`

`iac/zkmoney-app` creates each tier's reader role ([its README](../../zkmoney-app/README.md#cloud-console-reader)). Add an ARN only after that tier's apply, and compare it with `role_arn` in that tier's `terraform output cloud_console_reader`. To add the production ARN, append it to the list and keep the staging ARN.

Plan and apply this root from a workstation with administrator credentials. The plan must change only `aws_iam_policy.cloud_console_workload_boundary[0]`, whose `AssumeReaderRoles` statement gains the ARN. The console's own task policy also needs the ARN in `reader_role_arns` in the console repository's `infra/console`.

`terraform.tfvars.example` shows the list with both ARNs. Editing the example grants nothing; only an apply with the ARN in the `cloud_console` input changes the boundary.

### Remaining authority and limits

- Account administrators, including the wallet's `github-actions-admin-staging` (`AdministratorAccess`), can change everything here, read console state and read `/cloud-console/*` parameters.
- The plan role can be assumed by any pull request in the private console repository (forking is disabled) and reads console state, which holds the ALB origin-gate secret.
- The deploy role can run code as the console task role by registering and deploying a task definition, so it can use the task role's permissions indirectly. The `cloud-console` environment's reviewers gate it. It cannot assume a console role directly: an explicit deny overrides any trust policy it writes.
- `elasticloadbalancing:DescribeRules` and `ecs:DescribeTaskDefinition` have no resource type, and Terraform needs them for the console's own listener rule and task definition. Both roles can therefore read every listener rule and every task definition's container settings in this account, including any origin-gate header value in a listener rule. The checked-in staging tier disables wallet origin verification (`origin_verify_enabled` in `iac/zkmoney-app/environment.tf`); the step 1 inventory checks the live account. Enabling that check in staging, or drift found by the inventory, requires a new review. Wallet roles with these reads can see the console's origin-gate header and task definitions.
- Security-group rule resources are not name-scoped. Every rule action also needs a security group tagged `project = cloud-console`.
- The ECS, Elastic Load Balancing and Application Auto Scaling service-linked roles must already exist. The deploy role cannot create them.
- The deploy role has `ecs:CreateCluster` and `ecs:RegisterTaskDefinition` only on the console ARNs. The ECS developer guide says these actions accept no resource ARN, while the Service Authorization Reference lists resource types for them. The owner's bootstrap creates the cluster and the first task definition, so the deploy role's first task definition registration, or a cluster replacement, shows which is right. If AWS rejects it, the fix is a reviewed change to this root: `Resource = "*"` with `aws:RequestTag/project = cloud-console`, which both actions support.
- Nothing here has been applied or exercised yet. Pending: the step 1 inventory, the authenticated plan and apply of this root, the GitHub environment settings, the console repository's OIDC probe, the owner's bootstrap and binding (steps 5 and 6), the production DNS records (step 8), and the first console apply after step 6, which must confirm that the recorded ARNs allow changes to the distribution and to the scalable target and its policies.
