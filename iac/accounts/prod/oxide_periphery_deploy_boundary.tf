locals {
  periphery_account = data.aws_caller_identity.current.account_id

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
    ]
  })
}

resource "aws_iam_policy" "oxide_periphery_deploy_boundary" {
  name        = "github-actions-oxide-periphery-prod-boundary"
  description = "Permissions boundary for the prod Oxide periphery deploy role."

  policy = local.oxide_periphery_deploy_boundary

  tags = { env = "prod" }
}
