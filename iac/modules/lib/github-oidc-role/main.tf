# GitHub Actions OIDC role, one per env. The trust policy restricts to a repo subject prefix + ref patterns;
# permissions are passed in so callers tailor scope per env.

# Matches the roots; also pins the provider the module's own test suite initializes.
terraform {
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }
}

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

  sub_claim_prefix = coalesce(var.sub_claim_prefix, "repo:${var.repo}")

  # Branch/tag refs (`refs/...`) get the `:ref:` infix; everything else (`environment:NAME`,
  # `pull_request`) is already a fully-qualified sub suffix and is appended verbatim.
  subjects = [
    for ref in var.allowed_refs :
    startswith(ref, "refs/") ? "${local.sub_claim_prefix}:ref:${ref}" : "${local.sub_claim_prefix}:${ref}"
  ]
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
    # A caller that pins the reported prefix gets exact matching: its refs are literal.
    condition {
      test     = var.sub_claim_prefix == null ? "StringLike" : "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = local.subjects
    }
  }
}

resource "aws_iam_role" "this" {
  name                 = var.role_name != null ? var.role_name : "github-actions-${var.env}"
  assume_role_policy   = data.aws_iam_policy_document.trust.json
  permissions_boundary = var.permissions_boundary_arn
  max_session_duration = var.max_session_duration
  tags                 = var.tags
}

resource "aws_iam_role_policy_attachment" "managed" {
  for_each   = toset(var.managed_policy_arns)
  role       = aws_iam_role.this.name
  policy_arn = each.value
}

# Safe only because callers decide null-or-not statically — a value unknown until apply would make
# the count expression unknown at plan time.
resource "aws_iam_role_policy" "inline" {
  count  = var.inline_policy_json == null ? 0 : 1
  name   = "github-actions-${var.env}-inline"
  role   = aws_iam_role.this.id
  policy = var.inline_policy_json
}
