# Reader identity for the cloud-console in this tier's account: a role only the console task role can
# assume, a key only that role can decrypt with, and the ARN of the parameter an operator writes.
# Network access to RDS is configured separately.

data "aws_caller_identity" "current" {}
data "aws_region" "current" {}

locals {
  account_id    = data.aws_caller_identity.current.account_id
  region        = data.aws_region.current.region
  name          = "${var.name_prefix}-cloud-console-reader"
  parameter_arn = "arn:aws:ssm:${local.region}:${local.account_id}:parameter${var.parameter_name}"

  # SSM encrypts each SecureString with its parameter ARN as encryption context, so this condition
  # limits every key use to the one parameter.
  ssm_parameter_conditions = {
    "kms:ViaService"                      = "ssm.${local.region}.amazonaws.com"
    "kms:EncryptionContext:PARAMETER_ARN" = local.parameter_arn
  }
}

resource "aws_iam_role" "reader" {
  name        = local.name
  description = "Read the cloud-console reader credential for ${var.name_prefix}"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { AWS = var.console_task_role_arn }
      Action    = "sts:AssumeRole"
    }]
  })
  tags = var.tags
}

resource "aws_iam_role_policy" "reader" {
  name = local.name
  role = aws_iam_role.reader.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "ReadCredential"
        Effect   = "Allow"
        Action   = "ssm:GetParameter"
        Resource = local.parameter_arn
      },
      {
        Sid       = "DecryptCredential"
        Effect    = "Allow"
        Action    = "kms:Decrypt"
        Resource  = aws_kms_key.reader.arn
        Condition = { StringEquals = local.ssm_parameter_conditions }
      },
    ]
  })
}

# Every task role in the tier has kms:Decrypt on "*" through SSM, so the key policy does not delegate
# Decrypt to IAM. Account principals keep key administration and can encrypt for this parameter only.
resource "aws_kms_key" "reader" {
  description             = "cloud-console reader credential for ${var.name_prefix}"
  enable_key_rotation     = true
  deletion_window_in_days = 30
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AccountKeyAdministration"
        Effect    = "Allow"
        Principal = { AWS = "arn:aws:iam::${local.account_id}:root" }
        Action = [
          "kms:Describe*",
          "kms:Get*",
          "kms:List*",
          "kms:PutKeyPolicy",
          "kms:UpdateKeyDescription",
          "kms:EnableKey",
          "kms:DisableKey",
          "kms:EnableKeyRotation",
          "kms:DisableKeyRotation",
          "kms:RotateKeyOnDemand",
          "kms:TagResource",
          "kms:UntagResource",
          "kms:CreateAlias",
          "kms:UpdateAlias",
          "kms:DeleteAlias",
          "kms:RevokeGrant",
          "kms:ScheduleKeyDeletion",
          "kms:CancelKeyDeletion",
        ]
        Resource = "*"
      },
      {
        Sid       = "AccountWriteCredentialThroughSsm"
        Effect    = "Allow"
        Principal = { AWS = "arn:aws:iam::${local.account_id}:root" }
        Action    = ["kms:Encrypt", "kms:GenerateDataKey"]
        Resource  = "*"
        Condition = { StringEquals = local.ssm_parameter_conditions }
      },
      {
        Sid       = "ReaderDecryptThroughSsm"
        Effect    = "Allow"
        Principal = { AWS = aws_iam_role.reader.arn }
        Action    = "kms:Decrypt"
        Resource  = "*"
        Condition = { StringEquals = local.ssm_parameter_conditions }
      },
    ]
  })
  tags = var.tags
}

resource "aws_kms_alias" "reader" {
  name          = "alias/${local.name}"
  target_key_id = aws_kms_key.reader.key_id
}
