data "aws_iam_policy_document" "marketing" {
  statement {
    sid       = "SiteObjects"
    actions   = ["s3:PutObject"]
    resources = ["arn:aws:s3:::zk-money-apex-site/*"]
  }

  statement {
    sid       = "SiteList"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::zk-money-apex-site"]
  }

  statement {
    sid       = "SiteInvalidation"
    actions   = ["cloudfront:CreateInvalidation"]
    resources = ["arn:aws:cloudfront::${data.aws_caller_identity.current.account_id}:distribution/*"]
  }

  statement {
    sid       = "SiteFacts"
    actions   = ["ssm:GetParameter"]
    resources = ["arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/prod/facts/apex/*"]
  }
}

module "marketing" {
  source = "../../modules/lib/github-oidc-role"

  env              = "prod"
  role_name        = "github-actions-marketing-web-prod"
  repo             = var.github_repo
  sub_claim_prefix = var.github_sub_claim_prefix
  allowed_refs     = ["environment:marketing-production"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  inline_policy_json = data.aws_iam_policy_document.marketing.json

  tags = { env = "prod" }
}

import {
  to = module.marketing.aws_iam_role.this
  id = "github-actions-marketing-web-prod"
}

import {
  to = module.marketing.aws_iam_role_policy.inline[0]
  id = "github-actions-marketing-web-prod:github-actions-prod-inline"
}
