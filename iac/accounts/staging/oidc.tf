# ─── CI OIDC roles for the staging tier ──────────────────────────────────────
# Two roles, split on whether a pull request can assume them.
#
#   github-actions-admin-staging — AdministratorAccess, trust environment:staging. Every
#     credentialed staging job: terraform apply, backend deploy, contracts deploy, config-profile
#     publish, add_aud. What gates it is the GitHub `staging` environment's deployment branch
#     policy plus CODEOWNERS on /iac/, not an enumerated policy — an enumerated one can't grant
#     itself the iam:PutRolePolicy needed to manage its own role, and chasing AccessDenied per new
#     resource bought nothing the branch policy wasn't already buying.
#
#   github-actions-plan-staging — enumerated read-only, trust `pull_request`. The only role a PR
#     can assume, so the only one scoped by hand.

data "aws_iam_openid_connect_provider" "github" {
  count = var.oidc_provider_arn == null ? 1 : 0
  url   = "https://token.actions.githubusercontent.com"
}

locals {
  oidc_provider_arn = var.oidc_provider_arn != null ? var.oidc_provider_arn : data.aws_iam_openid_connect_provider.github[0].arn
}

# Not an actual ceiling — a no-op AllowAll boundary matching the two prod admin roles', pending a
# real restriction.
resource "aws_iam_policy" "admin_boundary" {
  name        = "github-actions-admin-staging-boundary"
  description = "Permissions boundary for the staging GitHub OIDC admin role."

  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Sid = "AllowAll", Effect = "Allow", Action = "*", Resource = "*" }]
  })
}

module "admin" {
  source = "../../modules/lib/github-oidc-role"

  env       = local.env
  role_name = "github-actions-admin-staging"
  repo      = var.github_repo

  # Branch eligibility is each environment's deployment branch policy in repo settings, not IaC.
  # The campaign's canonical deploys run in their own environment (its variables are the campaign
  # front end's build inputs) but under this same identity — one admin role per tier, as everywhere
  # else. Its PR-preview path keeps the narrow launch-campaign-ci-deploy-staging instead.
  allowed_refs = ["environment:staging", "environment:launch-campaign-staging"]

  # Contract deployment restores, updates, and publishes one registry slot under one credential set.
  max_session_duration = 7200

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  permissions_boundary_arn = aws_iam_policy.admin_boundary.arn
  managed_policy_arns      = ["arn:aws:iam::aws:policy/AdministratorAccess"]

  tags = { githubRepo = var.github_repo }
}

# ─── Read-only plan role ─────────────────────────────────────────────────────
# Scoped by AWS service family to what iac/zkmoney-app's modules touch as staging. Actions are
# reads except the state-lock Put/Delete Terraform needs even to plan. This root's own resources
# are absent: it is applied from a workstation, never planned in CI.
data "aws_iam_policy_document" "plan" {
  # Most EC2 network actions have no resource-level ARN support — Resource "*" is the API
  # limitation, not a broadening.
  statement {
    sid       = "Ec2Read"
    actions   = ["ec2:Describe*", "ec2:Get*", "ec2:List*"]
    resources = ["*"]
  }

  # The scalable-target id is AWS-generated — nothing to scope against.
  statement {
    sid       = "ApplicationAutoscalingRead"
    actions   = ["application-autoscaling:Describe*", "application-autoscaling:List*"]
    resources = ["*"]
  }

  # These Describe/List verbs enumerate the whole account and accept no resource ARN.
  statement {
    sid = "ElbRdsEcsWafRead"
    actions = [
      "elasticloadbalancing:Describe*",
      "rds:Describe*", "rds:ListTagsForResource",
      "ecs:Describe*", "ecs:List*",
      "wafv2:Get*", "wafv2:List*", "wafv2:DescribeManagedRuleGroup",
    ]
    resources = ["*"]
  }

  statement {
    sid     = "EcrRead"
    actions = ["ecr:Describe*", "ecr:Get*", "ecr:List*"]
    resources = [
      "arn:aws:ecr:${var.aws_region}:${data.aws_caller_identity.current.account_id}:repository/${local.name_prefix}",
      "arn:aws:ecr:${var.aws_region}:${data.aws_caller_identity.current.account_id}:repository/${local.name_prefix}-buildcache",
    ]
  }

  # API Gateway, CloudFront and ACM all assign opaque ids at creation.
  statement {
    sid       = "Apigatewayv2Read"
    actions   = ["apigateway:GET"]
    resources = ["*"]
  }

  # Describe* covers DescribeKeyValueStore + DescribeFunction, the refresh reads for the
  # web-wallet auth KVS and viewer-request function.
  statement {
    sid       = "CloudfrontAcmRead"
    actions   = ["cloudfront:Get*", "cloudfront:List*", "cloudfront:Describe*", "acm:Describe*", "acm:List*", "acm:GetCertificate"]
    resources = ["*"]
  }

  statement {
    sid     = "StateObject"
    actions = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    # Wildcard, not the exact key: S3-native locking writes a sibling terraform.tfstate.tflock —
    # an exact-key resource means plan can't even acquire the lock.
    resources = ["arn:aws:s3:::obsidion-tfstate-staging/iac/envs/staging/app/terraform.tfstate*"]
  }

  statement {
    sid       = "StateBucketList"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::obsidion-tfstate-staging"]
  }

  # var, not a module output — the bucket lives in iac/zkmoney-app and this root has no
  # terraform_remote_state read into it. S3 ARNs are deterministic from the name.
  statement {
    sid       = "AddressRegistryBucketRead"
    actions   = ["s3:Get*", "s3:List*"]
    resources = ["arn:aws:s3:::${var.address_registry_bucket_name}", "arn:aws:s3:::${var.address_registry_bucket_name}/*"]
  }

  # The deploy's bridge-claim resume state. Named outside obsidion-staging-* on purpose:
  # TierBucketsRead below grants object reads, and these objects can carry a claim secret. Bucket
  # ARN only — a plan refresh needs the bucket's configuration, never its contents.
  statement {
    sid       = "DeployStateBucketConfigRead"
    actions   = ["s3:Get*", "s3:List*"]
    resources = ["arn:aws:s3:::obsidion-deploy-state-staging"]
  }

  # The tier's own static-store buckets follow the obsidion-staging-* naming (config-service,
  # web-wallet, buildcache, …), so one read grant covers every present and future one — a plan
  # refresh 403s on any bucket the tier creates that this role cannot read.
  statement {
    sid       = "TierBucketsRead"
    actions   = ["s3:Get*", "s3:List*"]
    resources = ["arn:aws:s3:::obsidion-staging-*", "arn:aws:s3:::obsidion-staging-*/*"]
  }

  # Records only — staging doesn't own the zone (iac/accounts/prod does). No resource-level ARN
  # support on these actions.
  statement {
    sid = "Route53RecordsRead"
    actions = [
      "route53:GetHostedZone", "route53:ListHostedZones",
      "route53:ListResourceRecordSets", "route53:ListTagsForResource",
    ]
    resources = ["*"]
  }

  # Prefix-wide for the same reason as TierBucketsRead: every tier Lambda is ${name_prefix}-*
  # and each new one otherwise 403s the PR plan. Get* returns env vars, but StateObject already
  # grants the state file, a superset of anything in them.
  statement {
    sid       = "LambdaRead"
    actions   = ["lambda:Get*", "lambda:List*"]
    resources = ["arn:aws:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${local.name_prefix}-*"]
  }

  # KMS key ARNs are opaque UUIDs, so per-key scoping would need a policy edit for every key the
  # tier creates (the account-service domainOwner signing key today). Read-only, account-wide.
  statement {
    sid       = "KmsRead"
    actions   = ["kms:Describe*", "kms:Get*", "kms:List*"]
    resources = ["*"]
  }

  # The contracts deploy adds each oxide version's FPC funder as a registration-fee beneficiary,
  # a call only the domainOwner sends. Sign is limited to that key by its alias.
  statement {
    sid       = "KmsSignDomainOwner"
    actions   = ["kms:Sign"]
    resources = ["*"]
    condition {
      test     = "ForAnyValue:StringEquals"
      variable = "kms:ResourceAliases"
      values   = ["alias/${local.name_prefix}-account-service-domain-owner"]
    }
  }

  statement {
    sid = "SsmRead"
    actions = [
      "ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath",
      "ssm:ListTagsForResource",
    ]
    resources = ["arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/staging/*"]
  }

  # ssm:DescribeParameters has no resource-level permission support — bulk list over the account;
  # the service-secret data lookups call it before GetParameter.
  statement {
    sid       = "SsmDescribeParameters"
    actions   = ["ssm:DescribeParameters"]
    resources = ["*"]
  }

  # The bastion's AMI lookup reads an AWS-owned public parameter — a namespace with no account id
  # segment.
  statement {
    sid       = "SsmAwsPublicParameters"
    actions   = ["ssm:GetParameter"]
    resources = ["arn:aws:ssm:${var.aws_region}::parameter/aws/service/*"]
  }

  statement {
    sid     = "LogsRead"
    actions = ["logs:ListTagsForResource"]
    # Both ARN forms: AWS is inconsistent about the trailing `:*` across its own logs API surface.
    # us-east-1 holds the CloudFront-scoped WAF log groups.
    resources = [
      "arn:aws:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:*${local.name_prefix}*",
      "arn:aws:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:*${local.name_prefix}*:*",
      "arn:aws:logs:us-east-1:${data.aws_caller_identity.current.account_id}:log-group:*${local.name_prefix}*",
      "arn:aws:logs:us-east-1:${data.aws_caller_identity.current.account_id}:log-group:*${local.name_prefix}*:*",
    ]
  }

  # These describe calls have no resource-level permission support.
  statement {
    sid       = "LogsDescribe"
    actions   = ["logs:DescribeLogGroups", "logs:DescribeMetricFilters"]
    resources = ["*"]
  }

  statement {
    sid = "ObservabilityRead"
    actions = [
      "cloudwatch:DescribeAlarms", "cloudwatch:GetDashboard", "cloudwatch:ListDashboards", "cloudwatch:ListTagsForResource",
      "sns:GetTopicAttributes", "sns:ListSubscriptionsByTopic", "sns:ListTagsForResource",
    ]
    resources = ["*"]
  }

  # EventBridge Scheduler (aws_scheduler_schedule), so scheduler:*, not events:*. The module sets
  # no group_name, hence "default".
  statement {
    sid       = "SchedulerRead"
    actions   = ["scheduler:GetSchedule", "scheduler:ListTagsForResource"]
    resources = ["arn:aws:scheduler:${var.aws_region}:${data.aws_caller_identity.current.account_id}:schedule/default/${local.name_prefix}-oidc-jwk-cron"]
  }

  # Every role the tier's modules create follows ${name_prefix}-*; instance-profile/ is the
  # bastion's distinct ARN path under the same name. No PassRole: plan launches nothing.
  statement {
    sid     = "IamReadOwnRoles"
    actions = ["iam:Get*", "iam:List*"]
    resources = [
      "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/${local.name_prefix}-*",
      "arn:aws:iam::${data.aws_caller_identity.current.account_id}:instance-profile/${local.name_prefix}-*",
    ]
  }

  # The tier's prod-backed preview publish role and the OIDC provider its trust policy reads.
  statement {
    sid     = "IamReadPreviewPublishRole"
    actions = ["iam:Get*", "iam:List*"]
    resources = [
      "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/github-actions-web-wallet-prod-preview-${local.env}",
      "arn:aws:iam::${data.aws_caller_identity.current.account_id}:oidc-provider/token.actions.githubusercontent.com",
    ]
  }

  # Terraform's OIDC-provider lookup by URL enumerates the account first. AWS does not support
  # resource-level permissions for this List action, so it must be granted separately on "*".
  statement {
    sid       = "IamListOidcProviders"
    actions   = ["iam:ListOpenIDConnectProviders"]
    resources = ["*"]
  }
}

module "plan" {
  source = "../../modules/lib/github-oidc-role"

  env       = local.env
  role_name = "github-actions-plan-staging"
  repo      = var.github_repo

  # Plain "pull_request" is safe as the only subject — forking is off repo- and org-wide. An
  # `environment:` would replace this subject and break the assume, so the plan job carries none.
  allowed_refs = ["pull_request"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  inline_policy_json = data.aws_iam_policy_document.plan.json

  tags = { githubRepo = var.github_repo }
}
