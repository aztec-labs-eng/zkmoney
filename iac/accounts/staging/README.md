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

`cloud-console.tf` lets the separate `aztec-labs-eng/cloud-console` repository apply its own Terraform root (`infra/console`) in this account. That repository cannot create the role it runs as, so this root creates it. With `cloud_console = null`, the default, the file creates nothing and this root's plan is unchanged.

| Role | Trusted `sub` | Policies | Used by |
| --- | --- | --- | --- |
| `github-actions-cloud-console-plan` | `<prefix>:pull_request` | `read`, `state_read` | pull-request plan, run with `-lock=false` and no `environment:` |
| `github-actions-cloud-console-deploy` | `<prefix>:environment:cloud-console` | `read`, `state_write`, `deploy_runtime`, `deploy_network`, `deploy_guardrails` | pre-apply checks, plan and apply of `infra/console` |
| `github-actions-cloud-console-publish` | `<prefix>:environment:cloud-console-publish` | `publish` | image push to the `cloud-console` ECR repository |

`<prefix>` is `repo:aztec-labs-eng@278675722/cloud-console@1385837775`, the immutable prefix GitHub reports for that repository (`GET /repos/aztec-labs-eng/cloud-console/actions/oidc/customization/sub`). The name-only form `repo:aztec-labs-eng/cloud-console` does not match its tokens. The audience is `sts.amazonaws.com`. Each role trusts exactly one subject, with `StringEquals`.

State lives in a dedicated bucket, `cloud-console-tfstate-<account-id>`, key `infra/console/terraform.tfstate`: versioned, TLS-only, SSE-KMS with its own rotating key (`alias/cloud-console-tfstate`), locked by the S3 lockfile. The bucket and key have `prevent_destroy`, so setting `cloud_console` back to null fails the plan instead of deleting console state.

Every console IAM role must carry the permissions boundary `github-actions-cloud-console-workload-boundary`. It allows ECR pull, writes to `/ecs/cloud-console-*` logs, the five `/cloud-console/` central parameters with SSM-only decryption, `PutItem` on `cloud-console-oauth-transactions`, and `sts:AssumeRole` on the exact reader roles in `reader_role_arns`. List both the staging and the prod reader role there. The reader roles' trust names the task role ARN, and AWS applies a permissions boundary to that role even when the reader role is in the same account. Reader parameters and keys are reachable only through those reader roles.

### What `infra/console` must follow

The deploy policies depend on these conventions:

- Resource names start with `cloud-console`: ECR repository `cloud-console`, ECS cluster `cloud-console`, task families `cloud-console-*`, ALB `cloud-console`, target groups `cloud-console-*`, table `cloud-console-oauth-transactions`, log groups `/ecs/cloud-console-*`, IAM roles `cloud-console-*`.
- The provider sets the default tag `project = "cloud-console"`. Security groups and their rules are scoped by it.
- The account owner creates the CloudFront distribution and the service's scalable target (step 5 below). Creating either with tags also takes the service's `TagResource`, and neither service has a condition key that tells that apart from tagging an existing resource, or a key that names the ECS service a new scalable target is for. The console roles can therefore create neither, and they reach only the distribution and scalable target recorded in `cloud_console`.
- Every IAM role sets the boundary from `terraform output cloud_console` and uses inline policies only. The deploy role cannot attach managed policies.
- Task definitions set `skip_destroy = true`. `ecs:DeregisterTaskDefinition` has no resource type, so the deploy role does not have it.
- CloudFront uses AWS-managed cache and origin-request policies, and certificates are inputs. The deploy role has no CloudFront policy or ACM write access.
- Route 53 changes are limited to A and AAAA records of `cloud_console.host` in `cloud_console.route53_zone_id`. The zone is referenced by id; neither role can list hosted zones.
- The replay table uses DynamoDB's AWS-owned key. With another key the provider calls `kms:DescribeKey`, which no role has.
- The pull-request plan job runs without an `environment:`. An environment replaces the `pull_request` subject, and the plan role would refuse the token.
- The deploy role may read the five central parameters without decryption, to check that the manifest's versions exist. It never gets `kms:Decrypt` for them.

### Enable and hand off

1. Before enabling, a read-only inventory of this account must confirm that no wallet listener rule carries an origin-gate header (see "Remaining authority and limits"). Then set `cloud_console` in `terraform.tfvars` with verified values: the console VPC, the zone and host, and the reader role ARNs once those roles exist. None has a default. Leave `distribution_id` and `scalable_target_arn` unset until step 6.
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
6. Record them in `cloud_console`: `distribution_id` is `terraform output -raw distribution_id` in `infra/console`, and `scalable_target_arn` is the `arn` in `terraform state show module.console.module.service.aws_appautoscaling_target.this`. Plan and apply this root; the plan must change only the `read`, `deploy_runtime` and `deploy_network` policies. Until then, a console plan that refreshes either resource fails.
7. The console deployment workflow applies the rest. Replacing the distribution or the scalable target repeats steps 5 and 6: the deploy role can delete them but cannot create new ones.

### Remaining authority and limits

- Account administrators, including the wallet's `github-actions-admin-staging` (`AdministratorAccess`), can change everything here, read console state and read `/cloud-console/*` parameters.
- The plan role can be assumed by any pull request in the private console repository (forking is disabled) and reads console state, which holds the ALB origin-gate secret.
- The deploy role can run code as the console task role by registering and deploying a task definition, so it can use the task role's permissions indirectly. The `cloud-console` environment's reviewers gate it. It cannot assume a console role directly: an explicit deny overrides any trust policy it writes.
- Some reads AWS cannot scope by resource: `elasticloadbalancing:DescribeRules` and `ecs:DescribeTaskDefinition` have no resource type, and Terraform needs them for the console's own listener rule and task definition. Both roles can therefore read every listener rule and every task definition's container settings in this account. The checked-in staging tier disables wallet origin verification (`origin_verify_enabled` in `iac/zkmoney-app/environment.tf`), so its listener rules carry no wallet origin-gate header. The pre-enablement inventory must confirm this; that live check is still pending. Enabling that check in staging or finding drift requires a new review. Wallet roles with these reads see the console's own origin-gate header and task definitions. CloudFront distribution reads, which return origin header values, are limited to the recorded distribution.
- Security-group rule resources are not name-scoped. Every rule action also needs a security group tagged `project = cloud-console`.
- The console roles reach one CloudFront distribution and one scalable target, by the id and ARN in `cloud_console`, and can create neither. They have no CloudFront or Application Auto Scaling grant on any other resource except `application-autoscaling:Describe*`, which has no resource type.
- AWS does not document which ARN authorizes an SSM `name:version` request, so the policies allow both the name and `name:*`.
- The ECS, Elastic Load Balancing and Application Auto Scaling service-linked roles must already exist. The deploy role cannot create them.
- The ECS developer guide says `ecs:CreateCluster` and `ecs:RegisterTaskDefinition` accept no resource ARN, while the Service Authorization Reference lists `cluster` and `task-definition` resource types for them. The deploy role grants both on the console ARNs. The owner's bootstrap creates the cluster and the first task definition, so the deploy role's first task definition registration, and any cluster replacement, must confirm them. A rejection is reported, not worked around at apply time; the candidate change, `Resource = "*"` with `aws:RequestTag/project = cloud-console` (both actions support that key), would land as a reviewed change to this root.
- None of this has been applied or exercised yet: the authenticated plan, the apply, the GitHub environment settings, the console repository's OIDC probe, and the owner's bootstrap and binding (steps 5 and 6) are all pending. The first console apply after step 6 must confirm that the recorded ARNs authorize changes to the distribution and to the scalable target and its policies.
