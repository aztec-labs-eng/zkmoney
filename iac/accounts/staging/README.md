# accounts/staging

Account-level setup for the staging AWS account: the `staging.zk.money` and `preview.zk.money` zones, DNSSEC, the staging CI roles, and the roles the separate cloud-console repository deploys with. Service records belong to the app roots, which look the zones up by name.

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
| `github-actions-admin-staging` | AdministratorAccess, 2 h sessions | `environment:staging`, `environment:launch-campaign-staging` | Secret `AWS_DEPLOY_ROLE_STAGING` in env `staging`; variable `AWS_DEPLOY_ROLE_ARN` in `launch-campaign-staging` |
| `github-actions-plan-staging` | Read-only plan of `iac/zkmoney-app` as staging (24 statements in `oidc.tf`) | `pull_request` | Repository secret `AWS_DEPLOY_ROLE_STAGING_INFRA_PLAN` |
| `github-actions-cloud-console-{plan,deploy,publish}` | Only when `cloud_console` is set. See [below](#cloud-console-deployment-roles) | The `cloud-console` repository | That repository's workflows |

The plan role can be assumed by any pull request, so it is read-only. It still needs write access to its own state lock file (`terraform.tfstate.tflock`). It carries no environment: an `environment:` claim would replace the `pull_request` subject and break the trust.

## Apply

```sh
cd iac/accounts/staging
cp terraform.tfvars.example terraform.tfvars      # first time only; then edit it
AWS_PROFILE=zkmoney-staging terraform init
AWS_PROFILE=zkmoney-staging terraform apply -target=module.admin -target=module.plan   # first time only
AWS_PROFILE=zkmoney-staging terraform apply
```

> [!IMPORTANT]
> CI never applies this root. If a PR needs a CI role to have more permissions, apply the role change here before that PR merges, or its CI job fails with `AccessDenied`. Nothing checks the live roles against this code, so drift shows up only as a CI failure.

## After apply

| Output | Do this |
| --- | --- |
| `admin_role_arn` | Set secret `AWS_DEPLOY_ROLE_STAGING` (env `staging`) and variable `AWS_DEPLOY_ROLE_ARN` (env `launch-campaign-staging`) |
| `plan_role_arn` | Set repository secret `AWS_DEPLOY_ROLE_STAGING_INFRA_PLAN` |
| `preview_zone_name_servers` | Must match the `preview` NS record in `iac/accounts/prod/dns.tf`. Update and apply prod before applying `iac/zkmoney-app` as staging (its preview certificate validates in this zone) |
| `ens_anchor_zone_ds_record` | The DS record for `staging.zk.money`. It is hard-coded in `iac/accounts/prod/dns.tf`; if it changes, edit it there and apply prod. Publish it only while prod serves this zone's NS delegation |
| `cloud_console` | Hand-off values for the cloud-console repository (null until enabled) |

The `_ens` TXT record value comes from `ens_anchor_owner_address` in `terraform.tfvars`: the staging deployer's address. Derive it with `cast wallet address`; never put the key itself in tfvars.

## Add a DNS record

Records that belong to a service go in that service's root. A record that belongs to no service (such as `download`, a Vercel project) goes in `dns.tf`'s record maps. A custom domain on Vercel does not lift Vercel's SSO gate; relax deployment protection on the Vercel environment if the page must open without a Vercel account.

## cloud-console deployment roles

`cloud-console.tf` lets the separate `aztec-labs-eng/cloud-console` repository apply its own Terraform (`infra/console`) in this account. That repository cannot create the role it runs as, so this root creates it. With `cloud_console = null` (the default) this file creates nothing.

> [!NOTE]
> None of this has been applied yet. The steps below are the plan for enabling it.

| Role | Trusted subject | Used for |
| --- | --- | --- |
| `github-actions-cloud-console-plan` | `<prefix>:pull_request` | PR plans, with `-lock=false` |
| `github-actions-cloud-console-deploy` | `<prefix>:environment:cloud-console` | Pre-apply checks, plan and apply of `infra/console` |
| `github-actions-cloud-console-publish` | `<prefix>:environment:cloud-console-publish` | Pushing images to the `cloud-console` ECR repo |

`<prefix>` is `repo:aztec-labs-eng@278675722/cloud-console@1385837775`, the immutable form GitHub reports at `GET /repos/aztec-labs-eng/cloud-console/actions/oidc/customization/sub`. Tokens do not match the name-only form. Audience `sts.amazonaws.com`; each role trusts exactly one subject.

Console state: bucket `cloud-console-tfstate-<account-id>`, key `infra/console/terraform.tfstate`, KMS `alias/cloud-console-tfstate`, S3 lockfile. Only the deploy role writes it. The bucket and key have `prevent_destroy`, so setting `cloud_console` back to null fails the plan instead of deleting console state.

### Rules `infra/console` must follow

The deploy policies assume these conventions:

- Every resource is named `cloud-console*`: ECR repo, ECS cluster, task families `cloud-console-*`, ALB, target groups `cloud-console-*`, table `cloud-console-oauth-transactions`, log groups `/ecs/cloud-console-*`, IAM roles `cloud-console-*`.
- The provider sets default tag `project = "cloud-console"`; security groups and rules are scoped by it.
- Every IAM role carries the permissions boundary from `terraform output cloud_console` and uses inline policies only.
- Task definitions set `skip_destroy = true`.
- CloudFront uses AWS-managed policies, certificates are inputs, and Route 53 changes are limited to the A and AAAA records of `cloud_console.host`.
- The replay table uses DynamoDB's AWS-owned key.
- The PR plan job has no `environment:`.
- The deploy role may read the five central `/cloud-console/*` parameters without decrypting them.
- The account owner creates the CloudFront distribution and the service's scalable target (step 5 below); the console roles cannot create either.

### Enable and hand off

1. Inventory the account read-only and confirm no wallet ALB listener rule carries an origin-gate header (see the limits below). Then set `cloud_console` in `terraform.tfvars`: VPC, zone, host, and the reader role ARNs once they exist. Leave `distribution_id` and `scalable_target_arn` unset.
2. Plan and apply this root. The plan must add only `cloud_console` resources.
3. Read `terraform output cloud_console`. Compare its role ARNs with the fixed names the console workflows build (`arn:aws:iam::<account-id>:role/github-actions-cloud-console-<plan|deploy|publish>`). Put the backend settings in `infra/console/backend.hcl`.
4. In the console repository, create environments `cloud-console` (required reviewers, `main` only) and `cloud-console-publish` (`main` only).
5. With administrator credentials, in a checkout of the console repo's reviewed `main`, after `terraform init -backend-config=backend.hcl` in `infra/console`:

   ```sh
   terraform apply \
     -target=module.console.module.edge.aws_cloudfront_distribution.this \
     -target=module.console.module.service.aws_appautoscaling_target.this
   ```

   Review that the plan creates only console resources. Under the console's zero-task bootstrap, the service starts no task.
6. Record `distribution_id` (`terraform output -raw distribution_id` in `infra/console`) and `scalable_target_arn` (the `arn` in `terraform state show module.console.module.service.aws_appautoscaling_target.this`) in `cloud_console`, then apply this root. The plan must change only `aws_iam_policy.cloud_console["read"]`, `["deploy_runtime"]` and `["deploy_network"]`.
7. The console's own workflow applies the rest. Replacing the distribution or scalable target repeats steps 5 and 6.

### Reader role ARNs

The console reads each tier's error reports by assuming that tier's reader role. The boundary's `AssumeReaderRoles` statement is built from `cloud_console.reader_role_arns` and must list both:

- `arn:aws:iam::482881544723:role/obsidion-staging-cloud-console-reader`
- `arn:aws:iam::478111025638:role/obsidion-prod-cloud-console-reader`

Add an ARN only after that tier's `iac/zkmoney-app` apply created the role, and compare it with `role_arn` in `output cloud_console_reader` ([zkmoney-app README](../../zkmoney-app/README.md#cloud-console-reader)). Applying the change must touch only `aws_iam_policy.cloud_console_workload_boundary[0]`. The console repo's `infra/console` needs the same ARN in its own `reader_role_arns`.

### Limits to know

- Account administrators, including `github-actions-admin-staging`, can change and read everything here, including console state and `/cloud-console/*` parameters.
- Any PR in the private console repo can assume the plan role and read console state, which holds the ALB origin-gate secret.
- The deploy role can run code as the console task role by deploying a task definition; the `cloud-console` environment's reviewers gate it.
- `elasticloadbalancing:DescribeRules` and `ecs:DescribeTaskDefinition` cannot be scoped, so the console roles can read every listener rule and task definition in the account. Staging's wallet ALB has no origin-gate header (`origin_verify_enabled` is off for staging); turning it on needs a new review.
- Security group rule actions also require a security group tagged `project = cloud-console`.
- The ECS, ELB and Application Auto Scaling service-linked roles must already exist.
- If AWS rejects the deploy role's scoped `ecs:CreateCluster` or `ecs:RegisterTaskDefinition`, the fix is a reviewed change to `Resource = "*"` with an `aws:RequestTag/project = cloud-console` condition.
