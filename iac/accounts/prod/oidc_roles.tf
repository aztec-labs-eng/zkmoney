

data "aws_iam_openid_connect_provider" "github" {
  count = var.oidc_provider_arn == null ? 1 : 0
  url   = "https://token.actions.githubusercontent.com"
}

locals {
  oidc_provider_arn = var.oidc_provider_arn != null ? var.oidc_provider_arn : data.aws_iam_openid_connect_provider.github[0].arn
}

# Permissions boundary for the apply role below — same no-op AllowAll shape as
# iac/envs/prod/app/admin-role.tf's admin_boundary. Not an actual ceiling; whatever
# guardrail requires broad roles to carry a boundary is satisfied without one.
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

  # DescribeKey/GetKeyPolicy/GetKeyRotationStatus/GetPublicKey reveal key spec,
  # resource policy, rotation state, and public key material — real signal about a
  # key this role doesn't own. Scoped by NotResource to this root's DNSSEC key (+ its
  # alias) rather than enumerating an allow-list, so this is the one carve-out. A
  # direct resource reference (aws_kms_key.dnssec.arn, dns.tf) now that the DNS zone
  # and these roles share one root/state — no more cross-root terraform_remote_state
  # read just to learn a key ARN that's local to this same state.
  # ListAliases/ListKeys are deliberately left out of this statement's action set:
  # neither has resource-level ARN support at all (AWS always evaluates them against
  # "*"), so a NotResource-scoped Deny here would misfire and break Terraform's own
  # refresh of aws_kms_alias.dnssec. ListResourceTags/ListGrants are left global too
  # — tag/grant metadata, not key material or policy, same low-sensitivity call this
  # codebase already makes for other unscopable KMS list actions.
  statement {
    sid     = "DenyKmsReadOutsideCoreDnssecKey"
    effect  = "Deny"
    actions = ["kms:Describe*", "kms:Get*"]
    not_resources = [
      aws_kms_key.dnssec.arn,
      "arn:aws:kms:us-east-1:${data.aws_caller_identity.current.account_id}:alias/dnssec/*",
    ]
  }

  # Neither dns.tf nor this file creates or references a Secrets Manager secret — no
  # "own resource" to except, so this is a full block.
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

  # Same subject as module.oidc's apply role — any job assuming this role runs in the
  # infra-core environment, so GitHub only ever stamps this token's sub as
  # environment:infra-core, regardless of the triggering event.
  allowed_refs = ["environment:infra-core"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  managed_policy_arns = ["arn:aws:iam::aws:policy/ReadOnlyAccess"]
  inline_policy_json  = data.aws_iam_policy_document.core_infra_read.json

  tags = { githubRepo = var.github_repo }
}
