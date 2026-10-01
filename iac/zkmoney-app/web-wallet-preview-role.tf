# Publish identity for prod-backed previews: previews/* and campaign/previews/* in the prod-preview bucket
# plus its facts. Trusts the publish-only `web-wallet-preview-prod` environment (default-branch policy), never
# a PR build's.

variable "github_repo" {
  description = "owner/name allowed to assume the preview publish role."
  type        = string
  default     = "aztec-labs-eng/obsidion-wallet"
}

locals {
  web_wallet_prod_preview_publish_enabled = var.environment == "staging"
  web_wallet_prod_preview_bucket_arn      = "arn:aws:s3:::obsidion-${var.environment}-web-wallet-prod-previews"
}

data "aws_iam_openid_connect_provider" "github" {
  count = local.web_wallet_prod_preview_publish_enabled ? 1 : 0
  url   = "https://token.actions.githubusercontent.com"
}

data "aws_iam_policy_document" "web_wallet_prod_preview_publish" {
  statement {
    sid     = "PreviewObjects"
    actions = ["s3:PutObject", "s3:DeleteObject"]
    resources = [
      "${local.web_wallet_prod_preview_bucket_arn}/previews/*",
      "${local.web_wallet_prod_preview_bucket_arn}/campaign/previews/*",
    ]
  }

  statement {
    sid       = "PreviewPrefixList"
    actions   = ["s3:ListBucket"]
    resources = [local.web_wallet_prod_preview_bucket_arn]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["previews/", "previews/*", "campaign/previews/", "campaign/previews/*"]
    }
  }

  # GetParameters (plural) is what the campaign publisher calls.
  statement {
    sid       = "ProdPreviewFacts"
    actions   = ["ssm:GetParameter", "ssm:GetParameters"]
    resources = ["arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/${var.environment}/facts/web-wallet/prod-preview/*"]
  }
}

module "web_wallet_prod_preview_publish" {
  count  = local.web_wallet_prod_preview_publish_enabled ? 1 : 0
  source = "../modules/lib/github-oidc-role"

  env       = var.environment
  role_name = "github-actions-web-wallet-prod-preview-${var.environment}"
  repo      = var.github_repo

  allowed_refs = ["environment:web-wallet-preview-prod"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = data.aws_iam_openid_connect_provider.github[0].arn

  inline_policy_json = data.aws_iam_policy_document.web_wallet_prod_preview_publish.json

  tags = { githubRepo = var.github_repo }
}

output "web_wallet_prod_preview_publish_role_arn" {
  description = "Set as AWS_PREVIEW_ROLE_ARN on the web-wallet-preview-prod GitHub environment (deployment branch policy: default branch only). Null on prod."
  value       = one(module.web_wallet_prod_preview_publish[*].role_arn)
}
