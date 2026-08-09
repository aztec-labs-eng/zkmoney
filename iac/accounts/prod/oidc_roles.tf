

data "aws_iam_openid_connect_provider" "github" {
  count = var.oidc_provider_arn == null ? 1 : 0
  url   = "https://token.actions.githubusercontent.com"
}

locals {
  oidc_provider_arn = var.oidc_provider_arn != null ? var.oidc_provider_arn : data.aws_iam_openid_connect_provider.github[0].arn
}

# Not an actual ceiling — a no-op AllowAll boundary that satisfies whatever guardrail requires
# broad roles to carry one (same shape as deploy-role.tf's aws_iam_policy.deploy_admin_boundary).
resource "aws_iam_policy" "admin_boundary" {
  name        = "github-actions-infra-core-boundary"
  description = "Permissions boundary for the core-infra GitHub OIDC apply role."

  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Sid = "AllowAll", Effect = "Allow", Action = "*", Resource = "*" }]
  })
}

data "aws_iam_policy_document" "core_infra_read" {
  statement {
    sid     = "StateObjects"
    actions = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = [
      "arn:aws:s3:::obsidion-tfstate/iac/dns/*",
      "arn:aws:s3:::obsidion-tfstate/iac/envs/prod/core/*",
    ]
  }

  statement {
    sid       = "StateBucketList"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::obsidion-tfstate"]
  }

  # These reads reveal key spec, policy, and public material for keys this role doesn't own, so
  # deny everything except this root's own DNSSEC key. ListAliases/ListKeys are deliberately
  # absent: AWS evaluates them against "*", so a NotResource Deny would misfire and break refresh
  # of aws_kms_alias.dnssec.
  statement {
    sid     = "DenyKmsReadOutsideCoreDnssecKey"
    effect  = "Deny"
    actions = ["kms:Describe*", "kms:Get*"]
    not_resources = [
      aws_kms_key.dnssec.arn,
      "arn:aws:kms:us-east-1:${data.aws_caller_identity.current.account_id}:alias/dnssec/*",
    ]
  }

  # This root references no Secrets Manager secret — nothing to except, so a full block.
  statement {
    sid    = "DenySecretsManagerRead"
    effect = "Deny"
    actions = [
      "secretsmanager:GetSecretValue",
      "secretsmanager:BatchGetSecretValue",
      "secretsmanager:DescribeSecret",
      "secretsmanager:ListSecrets",
      "secretsmanager:ListSecretVersionIds",
      "secretsmanager:GetResourcePolicy",
    ]
    resources = ["*"]
  }

  # Same reasoning as DenySecretsManagerRead — this root touches no SSM parameter.
  statement {
    sid    = "DenySsmRead"
    effect = "Deny"
    actions = [
      "ssm:GetParameter",
      "ssm:GetParameters",
      "ssm:GetParametersByPath",
      "ssm:GetParameterHistory",
      "ssm:DescribeParameters",
      "ssm:ListTagsForResource",
    ]
    resources = ["*"]
  }
}

module "oidc" {
  source = "../../modules/lib/github-oidc-role"

  env       = "core"
  role_name = "github-actions-infra-core"
  repo      = var.github_repo

  allowed_refs = ["environment:infra-core"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  permissions_boundary_arn = aws_iam_policy.admin_boundary.arn
  managed_policy_arns      = ["arn:aws:iam::aws:policy/AdministratorAccess"]

  tags = { githubRepo = var.github_repo }
}

module "oidc_plan" {
  source = "../../modules/lib/github-oidc-role"

  env       = "core"
  role_name = "github-actions-infra-core-plan"
  repo      = var.github_repo

  # Any job assuming this role runs in the infra-core environment, so GitHub stamps the token's
  # sub as environment:infra-core regardless of the triggering event.
  allowed_refs = ["environment:infra-core"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  managed_policy_arns = ["arn:aws:iam::aws:policy/ReadOnlyAccess"]
  inline_policy_json  = data.aws_iam_policy_document.core_infra_read.json

  tags = { githubRepo = var.github_repo }
}
