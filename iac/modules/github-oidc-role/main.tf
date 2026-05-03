# GitHub Actions OIDC role.
#
# One role per env. Trust policy restricts to a specific repo + a branch/tag
# pattern (e.g. refs/heads/alpha for staging; refs/tags/v* for mainnet).
# Permissions are passed in as policy_arns + inline_policy_json so callers
# tailor scope per env.

data "aws_caller_identity" "current" {}

# The GitHub OIDC provider is account-wide; create it once per AWS account.
# If it already exists, set create_oidc_provider = false and pass the ARN in.
resource "aws_iam_openid_connect_provider" "github" {
  count = var.create_oidc_provider ? 1 : 0

  url             = "https://token.actions.githubusercontent.com"
  client_id_list  = ["sts.amazonaws.com"]
  thumbprint_list = ["6938fd4d98bab03faadb97b34396831e3780aea1"]
}

locals {
  oidc_provider_arn = var.create_oidc_provider ? aws_iam_openid_connect_provider.github[0].arn : var.existing_oidc_provider_arn
}

data "aws_iam_policy_document" "trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [local.oidc_provider_arn]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }
    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:sub"
      values   = [for ref in var.allowed_refs : "repo:${var.repo}:ref:${ref}"]
    }
  }
}

resource "aws_iam_role" "this" {
  name               = "github-actions-${var.env}"
  assume_role_policy = data.aws_iam_policy_document.trust.json
  tags               = var.tags
}

resource "aws_iam_role_policy_attachment" "managed" {
  for_each   = toset(var.managed_policy_arns)
  role       = aws_iam_role.this.name
  policy_arn = each.value
}

resource "aws_iam_role_policy" "inline" {
  count  = var.inline_policy_json == null ? 0 : 1
  name   = "github-actions-${var.env}-inline"
  role   = aws_iam_role.this.id
  policy = var.inline_policy_json
}
