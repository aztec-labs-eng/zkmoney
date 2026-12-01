locals {
  periphery_account = data.aws_caller_identity.current.account_id

  # Built rather than read from the policy resource: the document names its own ARN.
  oxide_periphery_deploy_boundary_name = "github-actions-oxide-periphery-prod-boundary"
  oxide_periphery_deploy_boundary_arn  = "arn:aws:iam::${local.periphery_account}:policy/${local.oxide_periphery_deploy_boundary_name}"

  oxide_periphery_deploy_boundary = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "PeripheryServices"
        Effect = "Allow"
        NotAction = [
          "iam:*", "secretsmanager:*", "route53:*", "route53domains:*",
          "organizations:*", "account:*", "sso:*", "sso-directory:*", "identitystore:*",
        ]
        Resource = "*"
      },
      {
        Sid      = "IdentityReads"
        Effect   = "Allow"
        Action   = ["iam:Get*", "iam:List*"]
        Resource = "*"
      },
      {
        Sid    = "PeripheryRoles"
        Effect = "Allow"
        Action = "iam:*"
        Resource = [
          "arn:aws:iam::${local.periphery_account}:role/zkmoney-*",
          "arn:aws:iam::${local.periphery_account}:role/oxide-otel-collector-*",
          "arn:aws:iam::${local.periphery_account}:instance-profile/zkmoney-*",
          "arn:aws:iam::${local.periphery_account}:policy/zkmoney-*",
        ]
      },
      {
        Sid      = "ServiceLinkedRoles"
        Effect   = "Allow"
        Action   = "iam:CreateServiceLinkedRole"
        Resource = "arn:aws:iam::${local.periphery_account}:role/aws-service-role/*"
      },
      {
        Sid      = "PeripherySecrets"
        Effect   = "Allow"
        Action   = "secretsmanager:*"
        Resource = "arn:aws:secretsmanager:*:${local.periphery_account}:secret:zkmoney*"
      },
      {
        Sid      = "ManagedDatabaseSecrets"
        Effect   = "Allow"
        Action   = ["secretsmanager:CreateSecret", "secretsmanager:TagResource", "secretsmanager:DescribeSecret"]
        Resource = "arn:aws:secretsmanager:*:${local.periphery_account}:secret:rds!*"
      },
      {
        Sid      = "PeripheryDatabaseSecrets"
        Effect   = "Allow"
        Action   = "secretsmanager:GetSecretValue"
        Resource = "arn:aws:secretsmanager:*:${local.periphery_account}:secret:rds!*"
        Condition = {
          StringLike = { "secretsmanager:ResourceTag/aws:rds:primaryDBInstanceArn" = "arn:aws:rds:*:${local.periphery_account}:db:zkmoney-*" }
        }
      },
      {
        Sid      = "SecretsWithoutResource"
        Effect   = "Allow"
        Action   = ["secretsmanager:ListSecrets", "secretsmanager:GetRandomPassword"]
        Resource = "*"
      },
      {
        Sid      = "DnsReads"
        Effect   = "Allow"
        Action   = ["route53:Get*", "route53:List*"]
        Resource = "*"
      },
      {
        Sid      = "PeripheryDnsRecords"
        Effect   = "Allow"
        Action   = "route53:ChangeResourceRecordSets"
        Resource = aws_route53_zone.zk_money.arn
        Condition = {
          "ForAllValues:StringEquals" = { "route53:ChangeResourceRecordSetsRecordTypes" = ["A", "AAAA", "CNAME"] }
          Null                        = { "route53:ChangeResourceRecordSetsRecordTypes" = "false" }
        }
      },
      {
        Sid       = "RolesCarryThisBoundary"
        Effect    = "Deny"
        Action    = ["iam:CreateRole", "iam:PutRolePermissionsBoundary", "iam:AttachRolePolicy", "iam:PutRolePolicy", "iam:UpdateAssumeRolePolicy"]
        Resource  = "*"
        Condition = { StringNotEquals = { "iam:PermissionsBoundary" = local.oxide_periphery_deploy_boundary_arn } }
      },
      {
        Sid      = "KeepRoleBoundaries"
        Effect   = "Deny"
        Action   = "iam:DeleteRolePermissionsBoundary"
        Resource = "*"
      },
      {
        Sid      = "ProtectZkMoneyKeys"
        Effect   = "Deny"
        Action   = ["kms:Sign", "kms:DisableKey", "kms:ScheduleKeyDeletion", "kms:PutKeyPolicy", "kms:CreateGrant"]
        Resource = [aws_kms_key.dnssec.arn, var.account_service_domain_owner_key_arn]
      },
    ]
  })
}

resource "aws_iam_policy" "oxide_periphery_deploy_boundary" {
  name        = local.oxide_periphery_deploy_boundary_name
  description = "Permissions boundary for the prod Oxide periphery deploy role."

  policy = local.oxide_periphery_deploy_boundary

  tags = { env = "prod" }
}
