locals {
  preview_bucket_arns = [
    "arn:aws:s3:::obsidion-staging-web-wallet",
    "arn:aws:s3:::obsidion-staging-web-wallet-prod-previews",
    "arn:aws:s3:::staging-zk-money-apex-site",
  ]
}

data "aws_iam_policy_document" "preview" {
  statement {
    sid       = "PreviewObjects"
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = [for bucket in local.preview_bucket_arns : "${bucket}/previews/*"]
  }

  statement {
    sid       = "PreviewPrefixList"
    actions   = ["s3:ListBucket"]
    resources = local.preview_bucket_arns

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["previews/", "previews/*"]
    }
  }

  statement {
    sid     = "PreviewFacts"
    actions = ["ssm:GetParameter"]
    resources = [
      for fact in [
        "web-wallet/bucket",
        "web-wallet/distribution-id",
        "web-wallet/proxy-function",
        "web-wallet/preview-distribution-id",
        "web-wallet/prod-preview/bucket",
        "web-wallet/prod-preview/distribution-id",
        "web-wallet/prod-preview/host-zone",
        "apex/bucket",
        "apex/distribution-id",
      ] : "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/staging/facts/${fact}"
    ]
  }

  statement {
    sid       = "PreviewInvalidation"
    actions   = ["cloudfront:CreateInvalidation"]
    resources = ["arn:aws:cloudfront::${data.aws_caller_identity.current.account_id}:distribution/*"]
  }
}

module "preview" {
  source = "../../modules/lib/github-oidc-role"

  env              = "staging"
  role_name        = "github-actions-preview-staging"
  repo             = var.github_repo
  sub_claim_prefix = var.github_sub_claim_prefix
  allowed_refs     = ["environment:preview-deployments"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn
  inline_policy_json         = data.aws_iam_policy_document.preview.json

  tags = { githubRepo = var.github_repo }
}
