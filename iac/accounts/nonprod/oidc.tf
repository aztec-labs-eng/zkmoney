# ─── OIDC role for CI ────────────────────────────────────────────────────────

data "aws_iam_policy_document" "staging_deploy" {
  statement {
    actions = [
      "ssm:GetParameter",
      "ssm:GetParameters",
      "ssm:GetParametersByPath",
      "ssm:DescribeParameters",
    ]
    resources = ["arn:aws:ssm:${var.aws_region}:*:parameter/obsidion/staging/*"]
  }

  statement {
    actions   = ["kms:Decrypt"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["ssm.${var.aws_region}.amazonaws.com"]
    }
  }

  # BatchGetImage + GetDownloadUrlForLayer look read-only but buildx needs them: its post-push
  # manifest verification and gha cache reads 403 without them.
  statement {
    actions = [
      "ecr:GetAuthorizationToken",
      "ecr:BatchCheckLayerAvailability",
      "ecr:CompleteLayerUpload",
      "ecr:InitiateLayerUpload",
      "ecr:PutImage",
      "ecr:UploadLayerPart",
      "ecr:DescribeRepositories",
      "ecr:DescribeImages",
      "ecr:BatchGetImage",
      "ecr:GetDownloadUrlForLayer",
    ]
    resources = ["*"]
  }

  statement {
    actions = [
      "ecs:UpdateService",
      "ecs:DescribeServices",
      "ecs:DescribeTaskDefinition",
      "ecs:RegisterTaskDefinition",
      "ecs:ListTasks",
      "ecs:DescribeTasks",
    ]
    resources = ["*"]
  }

  # iam:PassRole for the task execution + per-service task roles when registering task defs
  statement {
    actions   = ["iam:PassRole"]
    resources = ["arn:aws:iam::*:role/${local.name_prefix}-*"]
  }

  # The deploy workflow pushes zips via update-function-code; the lambda modules ignore_changes on
  # the zip attrs so applies never regress the code (CI owns code, TF owns structure).
  statement {
    actions = [
      "lambda:UpdateFunctionCode",
      "lambda:GetFunction",
      "lambda:GetFunctionConfiguration",
    ]
    resources = ["arn:aws:lambda:${var.aws_region}:*:function:${local.name_prefix}-*"]
  }
}

data "aws_iam_openid_connect_provider" "github" {
  count = var.oidc_provider_arn == null ? 1 : 0
  url   = "https://token.actions.githubusercontent.com"
}

module "oidc" {
  source = "../../modules/lib/github-oidc-role"

  env  = local.env
  repo = var.github_repo
  # Branch eligibility is controlled by the staging environment's deployment branch policy in repo
  # settings, not in IaC.
  allowed_refs = ["environment:staging"]
  # Contract deployment restores, updates, and publishes one registry slot under one credential set.
  max_session_duration = 7200
  create_oidc_provider = false
  existing_oidc_provider_arn = (
    var.oidc_provider_arn != null
    ? var.oidc_provider_arn
    : data.aws_iam_openid_connect_provider.github[0].arn
  )
  inline_policy_json = data.aws_iam_policy_document.staging_deploy.json
}

# S3 bucket ARNs are deterministic from the name, so no cross-root reference to app (where the
# address-registry module lives) is needed.
data "aws_iam_policy_document" "oidc_address_registry" {
  statement {
    actions = ["s3:PutObject", "s3:GetObject", "s3:ListBucket"]
    resources = [
      "arn:aws:s3:::${var.address_registry_bucket_name}",
      "arn:aws:s3:::${var.address_registry_bucket_name}/*",
    ]
  }

  # CloudFront distribution IDs are AWS-assigned, so there is no deterministic ARN to scope to.
  statement {
    actions   = ["cloudfront:CreateInvalidation"]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "oidc_address_registry" {
  name   = "address-registry"
  role   = module.oidc.role_name
  policy = data.aws_iam_policy_document.oidc_address_registry.json
}

# Config-service profile publishing — same name-derived ARN reasoning as address-registry above.
data "aws_iam_policy_document" "oidc_config_service" {
  statement {
    actions = ["s3:PutObject", "s3:GetObject", "s3:ListBucket"]
    resources = [
      "arn:aws:s3:::${local.config_service_bucket_name}",
      "arn:aws:s3:::${local.config_service_bucket_name}/*",
    ]
  }

  # Same "AWS-assigned opaque ID" exception as address-registry above.
  statement {
    actions   = ["cloudfront:CreateInvalidation"]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "oidc_config_service" {
  count  = var.config_service_enabled ? 1 : 0
  name   = "config-service"
  role   = module.oidc.role_name
  policy = data.aws_iam_policy_document.oidc_config_service.json
}

# ─── OIDC roles for infra-apply CI (Terraform plan/apply) ──────────────────
# The deploy role above cannot touch the infra the app root manages; these two are additive:
# github-actions-infra-staging (apply, read-write) and -plan (read-only). One shared pair covers
# both staging roots — a resource's ARN doesn't care which root's *.tf declared it.
locals {
  infra_oidc_provider_arn = var.oidc_provider_arn != null ? var.oidc_provider_arn : data.aws_iam_openid_connect_provider.github[0].arn

  # Includes the deploy role: its name doesn't match the ${local.name_prefix}-* pattern the other
  # module-created roles follow, so its self-role-read must be granted here. Static strings, not
  # module outputs, so a -target-scoped apply of these roles doesn't pull module.oidc into the graph.
  infra_self_role_arns = [
    "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/github-actions-staging",
    "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/github-actions-infra-staging",
    "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/github-actions-infra-staging-plan",
  ]

  # This root creates the desktop publish role (desktop-publish-role.tf) but its name is outside the
  # ${local.name_prefix}-* pattern IamManageOwnRoles covers, so the apply role gets it by literal ARN.
  desktop_publish_role_arn = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/${local.desktop_publish_role_name}"

  # ARN patterns for app-root resources whose names we choose via name_prefix. Resources with
  # AWS-assigned IDs (CloudFront, ACM, WAF, autoscaling targets) fall back to Resource "*" below.
  infra_elb_arns = [
    "arn:aws:elasticloadbalancing:${var.aws_region}:${data.aws_caller_identity.current.account_id}:loadbalancer/app/${local.name_prefix}-*/*",
    "arn:aws:elasticloadbalancing:${var.aws_region}:${data.aws_caller_identity.current.account_id}:targetgroup/${local.name_prefix}-*/*",
    "arn:aws:elasticloadbalancing:${var.aws_region}:${data.aws_caller_identity.current.account_id}:listener/app/${local.name_prefix}-*/*/*",
    "arn:aws:elasticloadbalancing:${var.aws_region}:${data.aws_caller_identity.current.account_id}:listener-rule/app/${local.name_prefix}-*/*/*/*",
  ]
  infra_rds_arns = [
    "arn:aws:rds:${var.aws_region}:${data.aws_caller_identity.current.account_id}:db:${local.name_prefix}-*",
    "arn:aws:rds:${var.aws_region}:${data.aws_caller_identity.current.account_id}:subgrp:${local.name_prefix}-*",
    "arn:aws:rds:${var.aws_region}:${data.aws_caller_identity.current.account_id}:pg:${local.name_prefix}-*",
  ]
  infra_ecs_arns = [
    "arn:aws:ecs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:cluster/${local.name_prefix}-cluster",
    "arn:aws:ecs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:service/${local.name_prefix}-cluster/${local.name_prefix}-*",
    "arn:aws:ecs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:task-definition/${local.name_prefix}-*:*",
  ]
}

# Read-write policy for `terraform apply` (deploy-infra.yml). One statement per AWS service family
# the staging roots' modules touch — check both roots' module blocks before adding or removing one.
data "aws_iam_policy_document" "staging_infra" {
  # Most EC2 network actions have no resource-level ARN support — Resource "*" is the API
  # limitation, not a broadening.
  statement {
    sid       = "Ec2"
    actions   = ["ec2:*"]
    resources = ["*"]
  }

  # The scalable-target id is AWS-generated — nothing to scope against.
  statement {
    sid       = "ApplicationAutoscaling"
    actions   = ["application-autoscaling:*"]
    resources = ["*"]
  }

  statement {
    sid       = "Elb"
    actions   = ["elasticloadbalancing:*"]
    resources = local.infra_elb_arns
  }

  # These Describe/List verbs enumerate the whole account and accept no resource ARN; kept apart
  # from the scoped mutate statements so a tightening pass can find them.
  statement {
    sid = "ElbRdsEcsDiscover"
    actions = [
      "elasticloadbalancing:Describe*",
      "rds:Describe*",
      "rds:ListTagsForResource",
      "ecs:Describe*",
      "ecs:List*",
    ]
    resources = ["*"]
  }

  statement {
    sid       = "Rds"
    actions   = ["rds:*"]
    resources = local.infra_rds_arns
  }

  statement {
    sid       = "Ecs"
    actions   = ["ecs:*"]
    resources = local.infra_ecs_arns
  }

  # Repo management, distinct from the deploy role's push-only scope. Literal ARNs so a
  # -target-scoped apply doesn't pull the ecr-repo modules into the graph.
  statement {
    sid     = "Ecr"
    actions = ["ecr:*"]
    resources = [
      "arn:aws:ecr:${var.aws_region}:${data.aws_caller_identity.current.account_id}:repository/${local.name_prefix}",
      "arn:aws:ecr:${var.aws_region}:${data.aws_caller_identity.current.account_id}:repository/${local.name_prefix}-buildcache",
    ]
  }

  # API Gateway ids are AWS-assigned at creation — same Resource "*" exception class as
  # CloudfrontAcm below.
  statement {
    sid       = "Apigatewayv2"
    actions   = ["apigateway:*"]
    resources = ["*"]
  }

  # WAF ACL ids are AWS-assigned — same exception class as CloudfrontAcm below.
  statement {
    sid       = "Wafv2"
    actions   = ["wafv2:*"]
    resources = ["*"]
  }

  # AssociateWebACL targets the CloudFront distribution itself, whose id is AWS-assigned — hence a
  # separate Resource "*" statement.
  statement {
    sid       = "Wafv2Associate"
    actions   = ["wafv2:AssociateWebACL", "wafv2:DisassociateWebACL", "wafv2:GetWebACLForResource"]
    resources = ["*"]
  }

  # CloudFront and ACM both assign opaque ids at creation.
  statement {
    sid       = "CloudfrontAcm"
    actions   = ["cloudfront:*", "acm:*"]
    resources = ["*"]
  }

  statement {
    sid = "StateObject"
    actions = [
      "s3:GetObject", "s3:PutObject", "s3:DeleteObject",
    ]
    # Wildcard, not the exact key: S3-native locking writes a sibling terraform.tfstate.tflock —
    # an exact-key resource means plan can't even acquire the lock.
    resources = [
      "arn:aws:s3:::obsidion-tfstate-staging/iac/envs/staging/core/terraform.tfstate*",
      "arn:aws:s3:::obsidion-tfstate-staging/iac/envs/staging/app/terraform.tfstate*",
      "arn:aws:s3:::obsidion-tfstate-staging/iac/envs/staging/desktop/terraform.tfstate*",
    ]
  }

  statement {
    sid       = "StateBucketList"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::obsidion-tfstate-staging"]
  }

  # var, not module output — avoids pulling module.address_registry's ACM/Route53 dependencies
  # into a -target-scoped apply.
  statement {
    sid       = "AddressRegistryBucket"
    actions   = ["s3:*"]
    resources = ["arn:aws:s3:::${var.address_registry_bucket_name}", "arn:aws:s3:::${var.address_registry_bucket_name}/*"]
  }

  # iac/desktop-deployment's bucket — same name-derived ARN reasoning as address-registry above.
  statement {
    sid       = "DesktopDownloadsBucket"
    actions   = ["s3:*"]
    resources = ["arn:aws:s3:::${var.desktop_downloads_bucket_name}", "arn:aws:s3:::${var.desktop_downloads_bucket_name}/*"]
  }

  # Records only — staging doesn't own the zone (iac/accounts/prod does). These actions have no
  # resource-level ARN support.
  statement {
    sid = "Route53Records"
    actions = [
      "route53:GetHostedZone",
      "route53:ListHostedZones",
      "route53:ChangeResourceRecordSets",
      "route53:ListResourceRecordSets",
      "route53:GetChange",
      "route53:ListTagsForResource",
      # dnssec.tf's KSK and hosted-zone DNSSEC lifecycle.
      "route53:CreateKeySigningKey",
      "route53:DeleteKeySigningKey",
      "route53:ActivateKeySigningKey",
      "route53:DeactivateKeySigningKey",
      "route53:GetDNSSEC",
      "route53:EnableHostedZoneDNSSEC",
      "route53:DisableHostedZoneDNSSEC",
    ]
    resources = ["*"]
  }

  # Lambda ARNs are deterministic from the function name — literal ARNs avoid pulling the paylink
  # modules' zip dependencies into a -target-scoped apply.
  statement {
    sid     = "Lambda"
    actions = ["lambda:*"]
    resources = [
      "arn:aws:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${local.name_prefix}-paylink-get",
      "arn:aws:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${local.name_prefix}-paylink-store",
    ]
  }

  # Same deterministic-name reasoning as Lambda above.
  statement {
    sid       = "Dynamodb"
    actions   = ["dynamodb:*"]
    resources = ["arn:aws:dynamodb:${var.aws_region}:${data.aws_caller_identity.current.account_id}:table/${local.name_prefix}-paylinks"]
  }

  # kms:CreateKey can't be resource-scoped — no ARN exists for a key that doesn't exist yet.
  statement {
    sid       = "KmsCreate"
    actions   = ["kms:CreateKey"]
    resources = ["*"]
  }

  # kms:* because apply refreshes state and needs every read verb too; the resource list already
  # pins this to the one DNSSEC key and its alias, so the wildcard broadens nothing.
  statement {
    sid       = "KmsManageDnssecKey"
    actions   = ["kms:*"]
    resources = [aws_kms_key.dnssec.arn, "arn:aws:kms:us-east-1:${data.aws_caller_identity.current.account_id}:alias/dnssec/*"]
  }

  # kms:ListAliases has no resource-level permission support — bulk list over the whole account.
  statement {
    sid       = "KmsListAliases"
    actions   = ["kms:ListAliases"]
    resources = ["*"]
  }

  # Creates the parameter shells (app's module.secrets) — write verbs, unlike the read-only deploy
  # role above.
  statement {
    sid = "Ssm"
    actions = [
      "ssm:PutParameter", "ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath",
      "ssm:DeleteParameter", "ssm:AddTagsToResource",
      "ssm:RemoveTagsFromResource", "ssm:ListTagsForResource",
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
    sid     = "Logs"
    actions = ["logs:*"]
    # Both ARN forms: AWS is inconsistent about the trailing `:*` across its own logs API surface.
    resources = [
      "arn:aws:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:*${local.name_prefix}*",
      "arn:aws:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:*${local.name_prefix}*:*",
    ]
  }

  # logs:DescribeLogGroups has no resource-level permission support.
  statement {
    sid       = "LogsDescribeLogGroups"
    actions   = ["logs:DescribeLogGroups"]
    resources = ["*"]
  }

  # EventBridge Scheduler (aws_scheduler_schedule), so scheduler:*, not events:*. Literal ARN (the
  # module sets no group_name, so "default") avoids pulling module.core into a -target-scoped apply.
  statement {
    sid     = "Scheduler"
    actions = ["scheduler:*"]
    resources = [
      "arn:aws:scheduler:${var.aws_region}:${data.aws_caller_identity.current.account_id}:schedule/default/${local.name_prefix}-oidc-jwk-cron",
    ]
  }

  # Every role the roots' modules create follows ${name_prefix}-*; instance-profile/ is the
  # bastion's distinct ARN path under the same name.
  statement {
    sid     = "IamManageOwnRoles"
    actions = ["iam:*"]
    resources = [
      "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/${local.name_prefix}-*",
      "arn:aws:iam::${data.aws_caller_identity.current.account_id}:instance-profile/${local.name_prefix}-*",
    ]
  }

  # One literal role, not a github-actions-* pattern: the apply role manages the desktop publish role
  # this root declares and nothing else outside its name_prefix.
  statement {
    sid       = "IamManageDesktopPublishRole"
    actions   = ["iam:*"]
    resources = [local.desktop_publish_role_arn]
  }

  statement {
    sid       = "IamPassRole"
    actions   = ["iam:PassRole"]
    resources = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/${local.name_prefix}-*"]
  }

  # Lookup only — this root never creates the provider; these actions have no ARN support.
  statement {
    sid       = "OidcProviderLookup"
    actions   = ["iam:ListOpenIDConnectProviders", "iam:GetOpenIDConnectProvider"]
    resources = ["*"]
  }

  statement {
    sid       = "SelfRoleRead"
    actions   = ["iam:Get*", "iam:List*"]
    resources = local.infra_self_role_arns
  }
}

# Read-only counterpart for `terraform plan` (ci-infra.yml). Same scoping as staging_infra; actions
# stripped to reads except the state-lock Put/Delete Terraform needs even to plan.
data "aws_iam_policy_document" "staging_infra_read" {
  statement {
    sid       = "Ec2Read"
    actions   = ["ec2:Describe*", "ec2:Get*", "ec2:List*"]
    resources = ["*"]
  }

  statement {
    sid       = "ApplicationAutoscalingRead"
    actions   = ["application-autoscaling:Describe*", "application-autoscaling:List*"]
    resources = ["*"]
  }

  statement {
    sid = "ElbRdsEcsWafRead"
    actions = [
      "elasticloadbalancing:Describe*",
      "rds:Describe*", "rds:ListTagsForResource",
      "ecs:Describe*", "ecs:List*",
      "wafv2:Get*", "wafv2:List*",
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

  # See Apigatewayv2 above.
  statement {
    sid       = "Apigatewayv2Read"
    actions   = ["apigateway:GET"]
    resources = ["*"]
  }

  statement {
    sid       = "CloudfrontAcmRead"
    actions   = ["cloudfront:Get*", "cloudfront:List*", "acm:Describe*", "acm:List*", "acm:GetCertificate"]
    resources = ["*"]
  }

  statement {
    sid = "StateObject"
    actions = [
      "s3:GetObject", "s3:PutObject", "s3:DeleteObject",
    ]
    # Wildcard covers the sibling tflock object — see StateObject above.
    resources = [
      "arn:aws:s3:::obsidion-tfstate-staging/iac/envs/staging/core/terraform.tfstate*",
      "arn:aws:s3:::obsidion-tfstate-staging/iac/envs/staging/app/terraform.tfstate*",
      "arn:aws:s3:::obsidion-tfstate-staging/iac/envs/staging/desktop/terraform.tfstate*",
    ]
  }

  statement {
    sid       = "StateBucketList"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::obsidion-tfstate-staging"]
  }

  statement {
    sid       = "AddressRegistryBucketRead"
    actions   = ["s3:Get*", "s3:List*"]
    resources = ["arn:aws:s3:::${var.address_registry_bucket_name}", "arn:aws:s3:::${var.address_registry_bucket_name}/*"]
  }

  statement {
    sid       = "DesktopDownloadsBucketRead"
    actions   = ["s3:Get*", "s3:List*"]
    resources = ["arn:aws:s3:::${var.desktop_downloads_bucket_name}", "arn:aws:s3:::${var.desktop_downloads_bucket_name}/*"]
  }

  statement {
    sid = "Route53RecordsRead"
    actions = [
      "route53:GetHostedZone", "route53:ListHostedZones",
      "route53:ListResourceRecordSets", "route53:ListTagsForResource",
      "route53:GetDNSSEC",
    ]
    resources = ["*"]
  }

  statement {
    sid     = "LambdaRead"
    actions = ["lambda:Get*", "lambda:List*"]
    resources = [
      "arn:aws:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${local.name_prefix}-paylink-get",
      "arn:aws:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:${local.name_prefix}-paylink-store",
    ]
  }

  statement {
    sid       = "DynamodbRead"
    actions   = ["dynamodb:Describe*", "dynamodb:List*"]
    resources = ["arn:aws:dynamodb:${var.aws_region}:${data.aws_caller_identity.current.account_id}:table/${local.name_prefix}-paylinks"]
  }

  statement {
    sid       = "KmsRead"
    actions   = ["kms:Describe*", "kms:Get*", "kms:List*"]
    resources = [aws_kms_key.dnssec.arn, "arn:aws:kms:us-east-1:${data.aws_caller_identity.current.account_id}:alias/dnssec/*"]
  }

  # See KmsListAliases above — no resource-level permission support.
  statement {
    sid       = "KmsListAliases"
    actions   = ["kms:ListAliases"]
    resources = ["*"]
  }

  statement {
    sid = "SsmRead"
    actions = [
      "ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath",
      "ssm:ListTagsForResource",
    ]
    resources = ["arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/staging/*"]
  }

  # See SsmDescribeParameters above — no resource-level permission support.
  statement {
    sid       = "SsmDescribeParameters"
    actions   = ["ssm:DescribeParameters"]
    resources = ["*"]
  }

  # See SsmAwsPublicParameters above.
  statement {
    sid       = "SsmAwsPublicParameters"
    actions   = ["ssm:GetParameter"]
    resources = ["arn:aws:ssm:${var.aws_region}::parameter/aws/service/*"]
  }

  statement {
    sid     = "LogsRead"
    actions = ["logs:ListTagsForResource"]
    # Both ARN forms — see Logs above.
    resources = [
      "arn:aws:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:*${local.name_prefix}*",
      "arn:aws:logs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:log-group:*${local.name_prefix}*:*",
    ]
  }

  # See LogsDescribeLogGroups above — no resource-level permission support.
  statement {
    sid       = "LogsDescribeLogGroups"
    actions   = ["logs:DescribeLogGroups"]
    resources = ["*"]
  }

  statement {
    sid       = "SchedulerRead"
    actions   = ["scheduler:GetSchedule", "scheduler:ListTagsForResource"]
    resources = ["arn:aws:scheduler:${var.aws_region}:${data.aws_caller_identity.current.account_id}:schedule/default/${local.name_prefix}-oidc-jwk-cron"]
  }

  # No PassRole: plan never registers or launches anything.
  statement {
    sid     = "IamReadOwnRoles"
    actions = ["iam:Get*", "iam:List*"]
    resources = [
      "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/${local.name_prefix}-*",
      "arn:aws:iam::${data.aws_caller_identity.current.account_id}:instance-profile/${local.name_prefix}-*",
      local.desktop_publish_role_arn,
    ]
  }

  statement {
    sid       = "OidcProviderLookup"
    actions   = ["iam:ListOpenIDConnectProviders", "iam:GetOpenIDConnectProvider"]
    resources = ["*"]
  }

  statement {
    sid       = "SelfRoleRead"
    actions   = ["iam:Get*", "iam:List*"]
    resources = local.infra_self_role_arns
  }
}

module "oidc_infra" {
  source = "../../modules/lib/github-oidc-role"

  env       = local.env
  role_name = "github-actions-infra-staging"
  repo      = var.github_repo

  allowed_refs = ["environment:staging"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.infra_oidc_provider_arn

  inline_policy_json = data.aws_iam_policy_document.staging_infra.json

  tags = { githubRepo = var.github_repo }
}

module "oidc_infra_plan" {
  source = "../../modules/lib/github-oidc-role"

  env       = local.env
  role_name = "github-actions-infra-staging-plan"
  repo      = var.github_repo

  # Plain "pull_request" is safe as the only subject — forking is off repo- and org-wide.
  allowed_refs = ["pull_request"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.infra_oidc_provider_arn

  inline_policy_json = data.aws_iam_policy_document.staging_infra_read.json

  tags = { githubRepo = var.github_repo }
}
