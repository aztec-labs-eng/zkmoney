locals {
  prod_app_state_object = "arn:aws:s3:::obsidion-tfstate-prod/iac/envs/prod/app/terraform.tfstate"

  prod_deploy_boundary = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "DeploymentServices"
        Effect = "Allow"
        NotAction = [
          "iam:*", "route53:*", "route53domains:*", "kms:*",
          "organizations:*", "account:*", "sso:*", "sso-directory:*", "identitystore:*",
        ]
        Resource = "*"
      },
      {
        Sid    = "ControlPlaneReads"
        Effect = "Allow"
        Action = [
          "iam:Get*", "iam:List*", "route53:Get*", "route53:List*",
          "kms:Describe*", "kms:Get*", "kms:List*",
        ]
        Resource = "*"
      },
      {
        Sid    = "PassEcsRoles"
        Effect = "Allow"
        Action = "iam:PassRole"
        Resource = [
          "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/obsidion-prod-ecs-execution",
          "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/obsidion-prod-account-service-task",
          "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/obsidion-prod-zkmoney-api-task",
        ]
        Condition = { StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" } }
      },
      {
        Sid       = "PassProxyRole"
        Effect    = "Allow"
        Action    = "iam:PassRole"
        Resource  = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/obsidion-prod-web-wallet-svc-proxy-lambda"
        Condition = { StringEquals = { "iam:PassedToService" = "lambda.amazonaws.com" } }
      },
      {
        Sid       = "PassBastionRole"
        Effect    = "Allow"
        Action    = "iam:PassRole"
        Resource  = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:role/obsidion-prod-bastion"
        Condition = { StringEquals = { "iam:PassedToService" = "ec2.amazonaws.com" } }
      },
      {
        Sid       = "DecryptDeployParameters"
        Effect    = "Allow"
        Action    = "kms:Decrypt"
        Resource  = "*"
        Condition = { StringEquals = { "kms:ViaService" = "ssm.${var.aws_region}.amazonaws.com" } }
      },
      {
        Sid      = "AppDnsRecords"
        Effect   = "Allow"
        Action   = "route53:ChangeResourceRecordSets"
        Resource = aws_route53_zone.zk_money.arn
        Condition = {
          "ForAllValues:StringEquals" = {
            "route53:ChangeResourceRecordSetsNormalizedRecordNames" = [
              "wallet.zk.money", "account.zk.money", "api.zk.money",
              "cdn.zk.money", "addresses.zk.money", "\\052.zk.money",
            ]
            "route53:ChangeResourceRecordSetsRecordTypes" = ["A", "AAAA"]
          }
          Null = {
            "route53:ChangeResourceRecordSetsNormalizedRecordNames" = "false"
            "route53:ChangeResourceRecordSetsRecordTypes"           = "false"
          }
        }
      },
      {
        Sid      = "CertificateValidation"
        Effect   = "Allow"
        Action   = "route53:ChangeResourceRecordSets"
        Resource = aws_route53_zone.zk_money.arn
        Condition = {
          "ForAllValues:StringLike" = {
            "route53:ChangeResourceRecordSetsNormalizedRecordNames" = ["_????????????????????????????????.zk.money"]
          }
          "ForAllValues:StringEquals" = { "route53:ChangeResourceRecordSetsRecordTypes" = ["CNAME"] }
          Null = {
            "route53:ChangeResourceRecordSetsNormalizedRecordNames" = "false"
            "route53:ChangeResourceRecordSetsRecordTypes"           = "false"
          }
        }
      },
      {
        Sid    = "NoOtherBucketsOrStateKeys"
        Effect = "Deny"
        Action = "s3:*"
        NotResource = concat(flatten([for bucket in [
          "obsidion-prod-web-wallet", "obsidion-prod-config-service",
          "obsidion-prod-address-registry", "obsidion-prod-tag-redirect-origin",
          ] : ["arn:aws:s3:::${bucket}", "arn:aws:s3:::${bucket}/*"]]), [
          "arn:aws:s3:::obsidion-tfstate-prod",
          local.prod_app_state_object, "${local.prod_app_state_object}.tflock",
          "arn:aws:s3:::obsidion-deploy-state-prod",
          "arn:aws:s3:::obsidion-deploy-state-prod/mainnet/state.json",
          "arn:aws:s3:::obsidion-deploy-state-prod/mainnet/passwordFpcBootstrap.json",
        ])
      },
      {
        Sid      = "PreserveStateObjects"
        Effect   = "Deny"
        Action   = "s3:DeleteObject"
        Resource = [local.prod_app_state_object, "arn:aws:s3:::obsidion-deploy-state-prod/*"]
      },
      {
        Sid    = "ProtectStateRecovery"
        Effect = "Deny"
        Action = [
          "s3:DeleteBucket*", "s3:DeleteObjectVersion", "s3:PutBucket*", "s3:PutObjectAcl",
          "s3:PutEncryptionConfiguration", "s3:PutLifecycleConfiguration",
          "s3:PutReplicationConfiguration",
        ]
        Resource = flatten([for bucket in ["obsidion-tfstate-prod", "obsidion-deploy-state-prod"] :
          ["arn:aws:s3:::${bucket}", "arn:aws:s3:::${bucket}/*"]
        ])
      },
      {
        Sid         = "WriteOnlyInfrastructureFacts"
        Effect      = "Deny"
        Action      = ["ssm:PutParameter", "ssm:DeleteParameter", "ssm:DeleteParameters"]
        NotResource = "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/prod/facts/*"
      },
      {
        Sid    = "ProtectCredentialsAndKeys"
        Effect = "Deny"
        Action = [
          "sts:AssumeRole*", "ssm:StartSession", "ssm:SendCommand", "ecs:ExecuteCommand",
          "secretsmanager:GetSecretValue", "kms:Sign", "kms:PutKeyPolicy", "kms:CreateGrant",
          "kms:DisableKey", "kms:ScheduleKeyDeletion",
        ]
        Resource = "*"
      },
    ]
  })
}
