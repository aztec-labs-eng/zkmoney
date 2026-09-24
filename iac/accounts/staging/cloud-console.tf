# ─── cloud-console deployment authority ──────────────────────────────────────
# Roles, state backend and permissions boundary for the separate aztec-labs-eng/cloud-console repository,
# which applies its own root (infra/console) in this account and cannot create the role it runs as. Nothing
# here exists until var.cloud_console is set. README.md describes the roles, the conventions infra/console
# must follow, and the authority these policies leave in place.

locals {
  cloud_console_enabled = var.cloud_console != null

  # GET /repos/aztec-labs-eng/cloud-console/actions/oidc/customization/sub, 2026-09-24:
  # use_immutable_subject = true.
  cloud_console_repo             = "aztec-labs-eng/cloud-console"
  cloud_console_sub_claim_prefix = "repo:aztec-labs-eng@278675722/cloud-console@1385837775"

  cloud_console_account = data.aws_caller_identity.current.account_id
  cloud_console_region  = var.aws_region

  cloud_console_state_bucket    = "cloud-console-tfstate-${local.cloud_console_account}"
  cloud_console_state_key       = "infra/console/terraform.tfstate"
  cloud_console_state_key_alias = "alias/cloud-console-tfstate"
  cloud_console_state_arns = [
    "arn:aws:s3:::${local.cloud_console_state_bucket}/${local.cloud_console_state_key}",
    "arn:aws:s3:::${local.cloud_console_state_bucket}/${local.cloud_console_state_key}.tflock",
  ]

  # The five values the console API loads at startup.
  cloud_console_central_parameter_arns = [
    for name in ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "SESSION_KEYS", "CURSOR_KEY", "ENVIRONMENTS"] :
    "arn:aws:ssm:${local.cloud_console_region}:${local.cloud_console_account}:parameter/cloud-console/${name}"
  ]

  cloud_console_arn = {
    ecr_repository = "arn:aws:ecr:${local.cloud_console_region}:${local.cloud_console_account}:repository/cloud-console"
    roles          = "arn:aws:iam::${local.cloud_console_account}:role/cloud-console-*"
    log_groups = [
      "arn:aws:logs:${local.cloud_console_region}:${local.cloud_console_account}:log-group:/ecs/cloud-console-*",
      "arn:aws:logs:${local.cloud_console_region}:${local.cloud_console_account}:log-group:/ecs/cloud-console-*:*",
    ]
    replay_table = "arn:aws:dynamodb:${local.cloud_console_region}:${local.cloud_console_account}:table/cloud-console-oauth-transactions"
  }

  cloud_console_boundary_name = "github-actions-cloud-console-workload-boundary"
  cloud_console_boundary_arn  = "arn:aws:iam::${local.cloud_console_account}:policy/${local.cloud_console_boundary_name}"

  # Wallet-owned identities, this file's own roles and policies, and the per-tier database reader roles'
  # parameters and keys. Neither the deploy role nor any role the console creates may touch them.
  cloud_console_denies = [
    {
      Sid    = "DenyWalletAndAuthorityIam"
      Effect = "Deny"
      Action = "iam:*"
      Resource = [
        "arn:aws:iam::${local.cloud_console_account}:role/obsidion-*",
        "arn:aws:iam::${local.cloud_console_account}:role/github-actions-*",
        "arn:aws:iam::${local.cloud_console_account}:policy/github-actions-*",
      ]
    },
    {
      # The deploy role can rewrite a console role's trust policy or create a role that trusts it; an explicit
      # deny here overrides such a same-account trust grant.
      Sid      = "DenyAssumeConsoleRoles"
      Effect   = "Deny"
      Action   = "sts:AssumeRole"
      Resource = local.cloud_console_arn.roles
    },
    {
      Sid      = "DenyBoundaryChange"
      Effect   = "Deny"
      Action   = ["iam:DeleteRolePermissionsBoundary", "iam:PutRolePermissionsBoundary"]
      Resource = "*"
    },
    {
      Sid      = "DenyReaderParameters"
      Effect   = "Deny"
      Action   = "ssm:*"
      Resource = "arn:aws:ssm:*:*:parameter/cloud-console-reader/*"
    },
    {
      Sid       = "DenyReaderKeys"
      Effect    = "Deny"
      Action    = "kms:*"
      Resource  = "*"
      Condition = { "ForAnyValue:StringLike" = { "kms:ResourceAliases" = "alias/obsidion-*-cloud-console-reader" } }
    },
  ]
}

# ─── State backend ───────────────────────────────────────────────────────────
# Separate from obsidion-tfstate-staging, which holds wallet state and seeded SecureString values. Locking is
# the S3 lockfile (<key>.tflock), so no DynamoDB table. The console's state holds its ALB origin-gate secret.

resource "aws_kms_key" "cloud_console_state" {
  count = local.cloud_console_enabled ? 1 : 0

  description         = "cloud-console Terraform state (${local.cloud_console_state_bucket})"
  enable_key_rotation = true

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_kms_alias" "cloud_console_state" {
  count = local.cloud_console_enabled ? 1 : 0

  name          = local.cloud_console_state_key_alias
  target_key_id = aws_kms_key.cloud_console_state[0].key_id
}

resource "aws_s3_bucket" "cloud_console_state" {
  count = local.cloud_console_enabled ? 1 : 0

  bucket = local.cloud_console_state_bucket

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_versioning" "cloud_console_state" {
  count = local.cloud_console_enabled ? 1 : 0

  bucket = aws_s3_bucket.cloud_console_state[0].id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "cloud_console_state" {
  count = local.cloud_console_enabled ? 1 : 0

  bucket = aws_s3_bucket.cloud_console_state[0].id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.cloud_console_state[0].arn
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_public_access_block" "cloud_console_state" {
  count = local.cloud_console_enabled ? 1 : 0

  bucket                  = aws_s3_bucket.cloud_console_state[0].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "cloud_console_state" {
  count = local.cloud_console_enabled ? 1 : 0

  bucket = aws_s3_bucket.cloud_console_state[0].id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_policy" "cloud_console_state" {
  count = local.cloud_console_enabled ? 1 : 0

  bucket = aws_s3_bucket.cloud_console_state[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "DenyInsecureTransport"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = ["arn:aws:s3:::${local.cloud_console_state_bucket}", "arn:aws:s3:::${local.cloud_console_state_bucket}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })

  depends_on = [aws_s3_bucket_public_access_block.cloud_console_state]
}

# ─── Policies ────────────────────────────────────────────────────────────────

locals {
  # By alias rather than key ARN, so every document is known at plan time. Only an account administrator can
  # move the alias.
  cloud_console_state_key_scope = {
    Resource = "arn:aws:kms:${local.cloud_console_region}:${local.cloud_console_account}:key/*"
    Condition = {
      "ForAnyValue:StringEquals" = { "kms:ResourceAliases" = local.cloud_console_state_key_alias }
      StringEquals               = { "kms:ViaService" = "s3.${local.cloud_console_region}.amazonaws.com" }
    }
  }

  # The :* forms cover name:version requests; AWS does not document which ARN authorizes them.
  cloud_console_central_parameter_resources = concat(
    local.cloud_console_central_parameter_arns,
    [for arn in local.cloud_console_central_parameter_arns : "${arn}:*"],
  )

  cloud_console_ec2 = "arn:aws:ec2:${local.cloud_console_region}:${local.cloud_console_account}"
  cloud_console_elb = "arn:aws:elasticloadbalancing:${local.cloud_console_region}:${local.cloud_console_account}"
  cloud_console_ecs = "arn:aws:ecs:${local.cloud_console_region}:${local.cloud_console_account}"

  # Managed policies hold at most 6,144 characters, so the deploy role's grants are split in three.
  cloud_console_policies = local.cloud_console_enabled ? {
    # Refresh reads for every resource type infra/console manages. The actions on "*" have no resource type
    # or enumerate the account; README.md lists what they expose.
    read = jsonencode({
      Version = "2012-10-17"
      Statement = [
        {
          Sid    = "DescribeAccountWide"
          Effect = "Allow"
          Action = [
            "ec2:DescribeSecurityGroups", "ec2:DescribeSecurityGroupRules", "ec2:DescribeNetworkInterfaces",
            "ec2:DescribeVpcs", "ec2:DescribeSubnets", "ec2:DescribeManagedPrefixLists",
            "ec2:GetManagedPrefixListEntries",
            # Elastic Load Balancing checks these with the caller's permissions when it creates the load
            # balancer and target group.
            "ec2:DescribeAccountAttributes", "ec2:DescribeAddresses", "ec2:DescribeInternetGateways",
            "elasticloadbalancing:Describe*",
            "ecs:Describe*", "ecs:List*",
            "application-autoscaling:Describe*",
            "cloudwatch:DescribeAlarms",
            "logs:DescribeLogGroups",
            "route53:GetChange",
          ]
          Resource = "*"
        },
        {
          # Distribution configs carry origin custom header values, such as other projects' origin gates.
          Sid       = "ReadConsoleDistribution"
          Effect    = "Allow"
          Action    = ["cloudfront:GetDistribution", "cloudfront:GetDistributionConfig", "cloudfront:ListTagsForResource"]
          Resource  = "arn:aws:cloudfront::${local.cloud_console_account}:distribution/*"
          Condition = { StringEquals = { "aws:ResourceTag/project" = "cloud-console" } }
        },
        {
          Sid       = "ReadConsoleScalingTags"
          Effect    = "Allow"
          Action    = "application-autoscaling:ListTagsForResource"
          Resource  = "arn:aws:application-autoscaling:${local.cloud_console_region}:${local.cloud_console_account}:scalable-target/*"
          Condition = { StringEquals = { "aws:ResourceTag/project" = "cloud-console" } }
        },
        {
          Sid    = "ReadConsoleEcr"
          Effect = "Allow"
          Action = [
            "ecr:DescribeRepositories", "ecr:DescribeImages", "ecr:ListImages", "ecr:ListTagsForResource",
            "ecr:GetLifecyclePolicy", "ecr:GetRepositoryPolicy",
          ]
          Resource = local.cloud_console_arn.ecr_repository
        },
        {
          Sid    = "ReadConsoleRoles"
          Effect = "Allow"
          Action = [
            "iam:GetRole", "iam:GetRolePolicy", "iam:ListRolePolicies", "iam:ListAttachedRolePolicies",
            "iam:ListRoleTags", "iam:ListInstanceProfilesForRole",
          ]
          Resource = local.cloud_console_arn.roles
        },
        {
          Sid    = "ReadConsoleTable"
          Effect = "Allow"
          Action = [
            "dynamodb:DescribeTable", "dynamodb:DescribeTimeToLive", "dynamodb:DescribeContinuousBackups",
            "dynamodb:ListTagsOfResource",
          ]
          Resource = local.cloud_console_arn.replay_table
        },
        {
          Sid      = "ReadConsoleLogGroups"
          Effect   = "Allow"
          Action   = ["logs:ListTagsForResource", "logs:ListTagsLogGroup"]
          Resource = local.cloud_console_arn.log_groups
        },
        {
          Sid      = "ReadConsoleZone"
          Effect   = "Allow"
          Action   = ["route53:GetHostedZone", "route53:ListResourceRecordSets", "route53:ListTagsForResource"]
          Resource = "arn:aws:route53:::hostedzone/${var.cloud_console.route53_zone_id}"
        },
      ]
    })

    state_read = jsonencode({
      Version = "2012-10-17"
      Statement = [
        {
          Sid      = "StateBucketList"
          Effect   = "Allow"
          Action   = "s3:ListBucket"
          Resource = "arn:aws:s3:::${local.cloud_console_state_bucket}"
        },
        {
          Sid      = "StateObjectRead"
          Effect   = "Allow"
          Action   = "s3:GetObject"
          Resource = local.cloud_console_state_arns[0]
        },
        merge({ Sid = "StateDecrypt", Effect = "Allow", Action = "kms:Decrypt" }, local.cloud_console_state_key_scope),
      ]
    })

    state_write = jsonencode({
      Version = "2012-10-17"
      Statement = [
        {
          Sid      = "StateBucketList"
          Effect   = "Allow"
          Action   = "s3:ListBucket"
          Resource = "arn:aws:s3:::${local.cloud_console_state_bucket}"
        },
        {
          Sid      = "StateObject"
          Effect   = "Allow"
          Action   = ["s3:GetObject", "s3:PutObject"]
          Resource = local.cloud_console_state_arns[0]
        },
        {
          Sid      = "LockObject"
          Effect   = "Allow"
          Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
          Resource = local.cloud_console_state_arns[1]
        },
        merge({ Sid = "StateKey", Effect = "Allow", Action = ["kms:Decrypt", "kms:Encrypt", "kms:GenerateDataKey"] }, local.cloud_console_state_key_scope),
      ]
    })

    # ECR, ECS, the console's IAM roles, scaling, logs, the replay table and the config version check.
    deploy_runtime = jsonencode({
      Version = "2012-10-17"
      Statement = [
        {
          Sid    = "ManageConsoleRepository"
          Effect = "Allow"
          Action = [
            "ecr:CreateRepository", "ecr:DeleteRepository", "ecr:PutImageTagMutability",
            "ecr:PutImageScanningConfiguration", "ecr:PutLifecyclePolicy", "ecr:DeleteLifecyclePolicy",
            "ecr:TagResource", "ecr:UntagResource",
            # The pre-apply check reads image labels from the config blob.
            "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer",
          ]
          Resource = local.cloud_console_arn.ecr_repository
        },
        {
          # No DeregisterTaskDefinition: it has no resource type, so it would reach every family in the
          # account. infra/console sets skip_destroy on its task definition instead.
          Sid    = "ManageConsoleEcs"
          Effect = "Allow"
          Action = [
            "ecs:CreateCluster", "ecs:DeleteCluster", "ecs:UpdateCluster", "ecs:UpdateClusterSettings",
            "ecs:PutClusterCapacityProviders",
            "ecs:CreateService", "ecs:UpdateService", "ecs:DeleteService",
            "ecs:RegisterTaskDefinition", "ecs:TagResource", "ecs:UntagResource",
          ]
          Resource = [
            "${local.cloud_console_ecs}:cluster/cloud-console",
            "${local.cloud_console_ecs}:service/cloud-console/*",
            "${local.cloud_console_ecs}:task-definition/cloud-console-*:*",
          ]
        },
        {
          Sid       = "PassConsoleRolesToEcs"
          Effect    = "Allow"
          Action    = "iam:PassRole"
          Resource  = local.cloud_console_arn.roles
          Condition = { StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" } }
        },
        {
          # Without the boundary a created role could hold any permission, and PassRole to a task would hand it
          # to the deploy role.
          Sid    = "ManageBoundedConsoleRoles"
          Effect = "Allow"
          Action = [
            "iam:CreateRole", "iam:DeleteRole", "iam:UpdateAssumeRolePolicy", "iam:UpdateRole",
            "iam:UpdateRoleDescription", "iam:PutRolePolicy", "iam:DeleteRolePolicy",
          ]
          Resource  = local.cloud_console_arn.roles
          Condition = { StringEquals = { "iam:PermissionsBoundary" = local.cloud_console_boundary_arn } }
        },
        {
          # TagRole and UntagRole do not support iam:PermissionsBoundary.
          Sid      = "TagConsoleRoles"
          Effect   = "Allow"
          Action   = ["iam:TagRole", "iam:UntagRole"]
          Resource = local.cloud_console_arn.roles
        },
        {
          # RegisterScalableTarget and TagResource also update existing targets, so the request tag alone would
          # let the deploy role relabel another project's target. The Null guard limits both to targets that
          # have no project tag, which on creation is the new console target.
          Sid      = "RegisterTaggedScalableTarget"
          Effect   = "Allow"
          Action   = "application-autoscaling:RegisterScalableTarget"
          Resource = "*"
          Condition = {
            StringEquals = { "aws:RequestTag/project" = "cloud-console", "application-autoscaling:service-namespace" = "ecs" }
            Null         = { "aws:ResourceTag/project" = "true" }
          }
        },
        {
          Sid      = "TagNewScalableTarget"
          Effect   = "Allow"
          Action   = "application-autoscaling:TagResource"
          Resource = "*"
          Condition = {
            StringEquals = { "aws:RequestTag/project" = "cloud-console" }
            Null         = { "aws:ResourceTag/project" = "true" }
          }
        },
        {
          Sid    = "ManageConsoleScaling"
          Effect = "Allow"
          Action = [
            "application-autoscaling:RegisterScalableTarget", "application-autoscaling:DeregisterScalableTarget",
            "application-autoscaling:PutScalingPolicy", "application-autoscaling:DeleteScalingPolicy",
            "application-autoscaling:TagResource", "application-autoscaling:UntagResource",
          ]
          Resource  = "*"
          Condition = { StringEquals = { "aws:ResourceTag/project" = "cloud-console" } }
        },
        {
          # Target tracking creates and deletes these alarms with the caller's permissions.
          Sid      = "ConsoleScalingAlarms"
          Effect   = "Allow"
          Action   = ["cloudwatch:PutMetricAlarm", "cloudwatch:DeleteAlarms"]
          Resource = "arn:aws:cloudwatch:${local.cloud_console_region}:${local.cloud_console_account}:alarm:TargetTracking-service/cloud-console/*"
        },
        {
          Sid    = "ManageConsoleTable"
          Effect = "Allow"
          Action = [
            "dynamodb:CreateTable", "dynamodb:DeleteTable", "dynamodb:UpdateTable", "dynamodb:UpdateTimeToLive",
            "dynamodb:UpdateContinuousBackups", "dynamodb:TagResource", "dynamodb:UntagResource",
          ]
          Resource = local.cloud_console_arn.replay_table
        },
        {
          Sid    = "ManageConsoleLogGroups"
          Effect = "Allow"
          Action = [
            "logs:CreateLogGroup", "logs:DeleteLogGroup", "logs:PutRetentionPolicy", "logs:DeleteRetentionPolicy",
            "logs:TagResource", "logs:UntagResource", "logs:TagLogGroup", "logs:UntagLogGroup",
          ]
          Resource = local.cloud_console_arn.log_groups
        },
        {
          # Pre-apply check that each manifest version exists. No kms:Decrypt: a SecureString read without
          # decryption returns ciphertext.
          Sid      = "CentralConfigVersions"
          Effect   = "Allow"
          Action   = ["ssm:GetParameter", "ssm:GetParameters"]
          Resource = local.cloud_console_central_parameter_resources
        },
      ]
    })

    # Security groups in the console VPC, the load balancer, the CloudFront distribution and the host record.
    deploy_network = jsonencode({
      Version = "2012-10-17"
      Statement = [
        {
          Sid      = "CreateSecurityGroupInConsoleVpc"
          Effect   = "Allow"
          Action   = "ec2:CreateSecurityGroup"
          Resource = "${local.cloud_console_ec2}:vpc/${var.cloud_console.vpc_id}"
        },
        {
          Sid       = "CreateTaggedSecurityGroup"
          Effect    = "Allow"
          Action    = "ec2:CreateSecurityGroup"
          Resource  = "${local.cloud_console_ec2}:security-group/*"
          Condition = { StringEquals = { "aws:RequestTag/project" = "cloud-console" } }
        },
        {
          Sid       = "TagSecurityGroupOnCreate"
          Effect    = "Allow"
          Action    = "ec2:CreateTags"
          Resource  = "${local.cloud_console_ec2}:security-group/*"
          Condition = { StringEquals = { "ec2:CreateAction" = "CreateSecurityGroup" } }
        },
        {
          Sid    = "ManageConsoleSecurityGroups"
          Effect = "Allow"
          Action = [
            "ec2:AuthorizeSecurityGroupIngress", "ec2:AuthorizeSecurityGroupEgress",
            "ec2:RevokeSecurityGroupIngress", "ec2:RevokeSecurityGroupEgress",
            "ec2:UpdateSecurityGroupRuleDescriptionsIngress", "ec2:UpdateSecurityGroupRuleDescriptionsEgress",
            "ec2:ModifySecurityGroupRules", "ec2:DeleteSecurityGroup", "ec2:CreateTags", "ec2:DeleteTags",
          ]
          Resource  = "${local.cloud_console_ec2}:security-group/*"
          Condition = { StringEquals = { "aws:ResourceTag/project" = "cloud-console" } }
        },
        {
          # Rule and prefix-list resources are checked only alongside the rule's security group, which the
          # statement above limits to console groups.
          Sid    = "ConsoleSecurityGroupRules"
          Effect = "Allow"
          Action = [
            "ec2:AuthorizeSecurityGroupIngress", "ec2:AuthorizeSecurityGroupEgress", "ec2:ModifySecurityGroupRules",
          ]
          Resource = [
            "${local.cloud_console_ec2}:security-group-rule/*",
            # ModifySecurityGroupRules checks the AWS-managed CloudFront prefix list an ALB rule references.
            "arn:aws:ec2:${local.cloud_console_region}:aws:prefix-list/*",
          ]
        },
        {
          Sid       = "TagSecurityGroupRuleOnCreate"
          Effect    = "Allow"
          Action    = "ec2:CreateTags"
          Resource  = "${local.cloud_console_ec2}:security-group-rule/*"
          Condition = { StringEquals = { "ec2:CreateAction" = ["AuthorizeSecurityGroupIngress", "AuthorizeSecurityGroupEgress"] } }
        },
        {
          Sid       = "ManageConsoleSecurityGroupRuleTags"
          Effect    = "Allow"
          Action    = ["ec2:CreateTags", "ec2:DeleteTags"]
          Resource  = "${local.cloud_console_ec2}:security-group-rule/*"
          Condition = { StringEquals = { "aws:ResourceTag/project" = "cloud-console" } }
        },
        {
          Sid    = "ManageConsoleLoadBalancer"
          Effect = "Allow"
          Action = [
            "elasticloadbalancing:CreateLoadBalancer", "elasticloadbalancing:CreateTargetGroup",
            "elasticloadbalancing:CreateListener", "elasticloadbalancing:CreateRule",
            "elasticloadbalancing:AddTags", "elasticloadbalancing:RemoveTags",
            "elasticloadbalancing:ModifyLoadBalancerAttributes", "elasticloadbalancing:ModifyTargetGroup",
            "elasticloadbalancing:ModifyTargetGroupAttributes", "elasticloadbalancing:ModifyListener",
            "elasticloadbalancing:ModifyListenerAttributes", "elasticloadbalancing:ModifyRule",
            "elasticloadbalancing:SetSecurityGroups", "elasticloadbalancing:SetSubnets",
            "elasticloadbalancing:SetIpAddressType", "elasticloadbalancing:SetRulePriorities",
            "elasticloadbalancing:AddListenerCertificates", "elasticloadbalancing:RemoveListenerCertificates",
            "elasticloadbalancing:DeleteLoadBalancer", "elasticloadbalancing:DeleteTargetGroup",
            "elasticloadbalancing:DeleteListener", "elasticloadbalancing:DeleteRule",
          ]
          Resource = [
            "${local.cloud_console_elb}:loadbalancer/app/cloud-console/*",
            "${local.cloud_console_elb}:listener/app/cloud-console/*",
            "${local.cloud_console_elb}:listener-rule/app/cloud-console/*",
            "${local.cloud_console_elb}:targetgroup/cloud-console-*/*",
          ]
        },
        {
          # CreateDistribution has no resource type.
          Sid       = "CreateTaggedDistribution"
          Effect    = "Allow"
          Action    = "cloudfront:CreateDistribution"
          Resource  = "*"
          Condition = { StringEquals = { "aws:RequestTag/project" = "cloud-console" } }
        },
        {
          # Tagging during creation, when the new distribution has no project tag yet. A distribution that
          # already carries another project's tag cannot be relabeled.
          Sid      = "TagNewDistribution"
          Effect   = "Allow"
          Action   = "cloudfront:TagResource"
          Resource = "arn:aws:cloudfront::${local.cloud_console_account}:distribution/*"
          Condition = {
            StringEquals = { "aws:RequestTag/project" = "cloud-console" }
            Null         = { "aws:ResourceTag/project" = "true" }
          }
        },
        {
          Sid    = "ManageConsoleDistribution"
          Effect = "Allow"
          Action = [
            "cloudfront:UpdateDistribution", "cloudfront:DeleteDistribution",
            "cloudfront:TagResource", "cloudfront:UntagResource",
          ]
          Resource  = "arn:aws:cloudfront::${local.cloud_console_account}:distribution/*"
          Condition = { StringEquals = { "aws:ResourceTag/project" = "cloud-console" } }
        },
        {
          Sid      = "ConsoleHostRecord"
          Effect   = "Allow"
          Action   = "route53:ChangeResourceRecordSets"
          Resource = "arn:aws:route53:::hostedzone/${var.cloud_console.route53_zone_id}"
          Condition = {
            "ForAllValues:StringEquals" = {
              "route53:ChangeResourceRecordSetsNormalizedRecordNames" = [var.cloud_console.host]
              "route53:ChangeResourceRecordSetsRecordTypes"           = ["A", "AAAA"]
            }
          }
        },
      ]
    })

    deploy_guardrails = jsonencode({
      Version   = "2012-10-17"
      Statement = local.cloud_console_denies
    })

    publish = jsonencode({
      Version = "2012-10-17"
      Statement = [
        {
          Sid      = "RegistryLogin"
          Effect   = "Allow"
          Action   = "ecr:GetAuthorizationToken"
          Resource = "*"
        },
        {
          Sid    = "PushConsoleImage"
          Effect = "Allow"
          Action = [
            "ecr:BatchCheckLayerAvailability", "ecr:InitiateLayerUpload", "ecr:UploadLayerPart",
            "ecr:CompleteLayerUpload", "ecr:PutImage", "ecr:BatchGetImage", "ecr:DescribeImages",
          ]
          Resource = local.cloud_console_arn.ecr_repository
        },
      ]
    })
  } : {}

  # The ceiling for the console's execution and task roles: ECR pull and log writes for the execution role;
  # the five central parameters, the OAuth replay table and the database reader roles for the task role.
  # Reader parameters and keys are reachable only through those reader roles.
  cloud_console_boundary = local.cloud_console_enabled ? jsonencode({
    Version = "2012-10-17"
    Statement = concat([
      {
        Sid      = "RegistryLogin"
        Effect   = "Allow"
        Action   = "ecr:GetAuthorizationToken"
        Resource = "*"
      },
      {
        Sid      = "PullConsoleImage"
        Effect   = "Allow"
        Action   = ["ecr:BatchCheckLayerAvailability", "ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage"]
        Resource = local.cloud_console_arn.ecr_repository
      },
      {
        Sid      = "WriteConsoleLogs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = local.cloud_console_arn.log_groups[1]
      },
      {
        Sid      = "ReadCentralConfig"
        Effect   = "Allow"
        Action   = ["ssm:GetParameter", "ssm:GetParameters"]
        Resource = local.cloud_console_central_parameter_resources
      },
      {
        # Key-agnostic: SSM passes the parameter ARN as encryption context, whichever key encrypts it.
        Sid      = "DecryptCentralConfig"
        Effect   = "Allow"
        Action   = "kms:Decrypt"
        Resource = "*"
        Condition = {
          StringEquals = {
            "kms:ViaService"                      = "ssm.${local.cloud_console_region}.amazonaws.com"
            "kms:EncryptionContext:PARAMETER_ARN" = local.cloud_console_central_parameter_arns
          }
        }
      },
      {
        Sid      = "OAuthReplayGuard"
        Effect   = "Allow"
        Action   = "dynamodb:PutItem"
        Resource = local.cloud_console_arn.replay_table
      },
      ], [
      for arns in [var.cloud_console.reader_role_arns] : {
        Sid      = "AssumeReaderRoles"
        Effect   = "Allow"
        Action   = "sts:AssumeRole"
        Resource = arns
      } if length(arns) > 0
    ], local.cloud_console_denies)
  }) : null
}

resource "aws_iam_policy" "cloud_console_workload_boundary" {
  count = local.cloud_console_enabled ? 1 : 0

  name        = local.cloud_console_boundary_name
  path        = "/" # cloud_console_boundary_arn assumes the root path.
  description = "Permissions boundary for roles the cloud-console deploy role creates."
  policy      = local.cloud_console_boundary
}

resource "aws_iam_policy" "cloud_console" {
  for_each = local.cloud_console_policies

  name        = "github-actions-cloud-console-${replace(each.key, "_", "-")}"
  description = "cloud-console ${replace(each.key, "_", " ")} (iac/accounts/staging/cloud-console.tf)."
  policy      = each.value
}

# ─── Roles ───────────────────────────────────────────────────────────────────

locals {
  cloud_console_roles = local.cloud_console_enabled ? {
    plan = { refs = ["pull_request"], policies = ["read", "state_read"] }
    deploy = {
      refs     = ["environment:cloud-console"]
      policies = ["read", "state_write", "deploy_runtime", "deploy_network", "deploy_guardrails"]
    }
    publish = { refs = ["environment:cloud-console-publish"], policies = ["publish"] }
  } : {}
}

module "cloud_console_role" {
  source   = "../../modules/lib/github-oidc-role"
  for_each = local.cloud_console_roles

  env              = local.env
  role_name        = "github-actions-cloud-console-${each.key}"
  repo             = local.cloud_console_repo
  sub_claim_prefix = local.cloud_console_sub_claim_prefix
  allowed_refs     = each.value.refs

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  tags = { githubRepo = local.cloud_console_repo }
}

resource "aws_iam_role_policy_attachment" "cloud_console" {
  for_each = merge([
    for role, spec in local.cloud_console_roles : {
      for policy in spec.policies : "${role}/${policy}" => { role = role, policy = policy }
    }
  ]...)

  role       = module.cloud_console_role[each.value.role].role_name
  policy_arn = aws_iam_policy.cloud_console[each.value.policy].arn
}
