# Publish identity for the prod site: the site bucket, its invalidation and the facts
# .github/scripts/marketing-web-publish.sh reads. Trusts only the `marketing-production`
# environment (main only, required reviewers).

locals {
  site_publish_enabled = var.environment == "prod"
  site_bucket_arn      = "arn:aws:s3:::${module.apex_tier.site_bucket}"
}

data "aws_iam_openid_connect_provider" "github" {
  count = local.site_publish_enabled ? 1 : 0
  url   = "https://token.actions.githubusercontent.com"
}

data "aws_iam_policy_document" "site_publish" {
  statement {
    sid       = "SiteObjects"
    actions   = ["s3:PutObject"]
    resources = ["${local.site_bucket_arn}/*"]
  }

  statement {
    sid       = "SiteList"
    actions   = ["s3:ListBucket"]
    resources = [local.site_bucket_arn]
  }

  statement {
    sid       = "SiteInvalidation"
    actions   = ["cloudfront:CreateInvalidation"]
    resources = [module.apex_tier.distribution_arn]
  }

  statement {
    sid       = "SiteFacts"
    actions   = ["ssm:GetParameter"]
    resources = [for fact in aws_ssm_parameter.fact : fact.arn]
  }
}

module "site_publish" {
  count  = local.site_publish_enabled ? 1 : 0
  source = "../modules/lib/github-oidc-role"

  env          = var.environment
  role_name    = "github-actions-marketing-web-${var.environment}"
  repo         = "aztec-labs-eng/obsidion-wallet"
  allowed_refs = ["environment:marketing-production"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = data.aws_iam_openid_connect_provider.github[0].arn

  inline_policy_json = data.aws_iam_policy_document.site_publish.json
}

output "site_publish_role_arn" {
  description = "Set as AWS_MARKETING_ROLE_ARN in the marketing-production GitHub environment."
  value       = one(module.site_publish[*].role_arn)
}
