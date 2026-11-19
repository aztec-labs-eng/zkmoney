data "aws_iam_policy_document" "marketing" {
  statement {
    sid       = "SiteObjects"
    actions   = ["s3:PutObject"]
    resources = ["arn:aws:s3:::staging-zk-money-apex-site/*"]
  }

  statement {
    sid       = "SiteList"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::staging-zk-money-apex-site"]
  }

  statement {
    sid       = "SiteInvalidation"
    actions   = ["cloudfront:CreateInvalidation"]
    resources = ["arn:aws:cloudfront::${data.aws_caller_identity.current.account_id}:distribution/*"]
  }

  statement {
    sid     = "SiteFacts"
    actions = ["ssm:GetParameter"]
    resources = [
      "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/staging/facts/apex/bucket",
      "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/staging/facts/apex/distribution-id",
    ]
  }
}

module "marketing" {
  source = "../../modules/lib/github-oidc-role"

  env              = "staging"
  role_name        = "github-actions-marketing-web-staging"
  repo             = var.github_repo
  sub_claim_prefix = var.github_sub_claim_prefix
  allowed_refs     = ["environment:marketing-staging"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn
  inline_policy_json         = data.aws_iam_policy_document.marketing.json

  tags = { githubRepo = var.github_repo }
}
