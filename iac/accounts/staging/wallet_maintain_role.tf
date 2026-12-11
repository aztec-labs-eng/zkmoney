data "aws_iam_policy_document" "maintenance" {
  statement {
    sid     = "WalletPages"
    actions = ["s3:GetObject", "s3:PutObject"]
    resources = [
      "arn:aws:s3:::obsidion-staging-web-wallet/index.html",
      "arn:aws:s3:::obsidion-staging-web-wallet/link.html",
      "arn:aws:s3:::obsidion-staging-web-wallet/request.html",
      "arn:aws:s3:::obsidion-staging-web-wallet/split.html",
      "arn:aws:s3:::obsidion-staging-web-wallet/pay.html",
      "arn:aws:s3:::obsidion-staging-web-wallet/index.live.html",
      "arn:aws:s3:::obsidion-staging-web-wallet/link.live.html",
      "arn:aws:s3:::obsidion-staging-web-wallet/request.live.html",
      "arn:aws:s3:::obsidion-staging-web-wallet/split.live.html",
      "arn:aws:s3:::obsidion-staging-web-wallet/pay.live.html",
    ]
  }

  statement {
    sid     = "ParkedPages"
    actions = ["s3:DeleteObject"]
    resources = [
      "arn:aws:s3:::obsidion-staging-web-wallet/index.live.html",
      "arn:aws:s3:::obsidion-staging-web-wallet/link.live.html",
      "arn:aws:s3:::obsidion-staging-web-wallet/request.live.html",
      "arn:aws:s3:::obsidion-staging-web-wallet/split.live.html",
      "arn:aws:s3:::obsidion-staging-web-wallet/pay.live.html",
    ]
  }

  statement {
    sid       = "WalletList"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::obsidion-staging-web-wallet"]
  }

  statement {
    sid       = "WalletInvalidation"
    actions   = ["cloudfront:CreateInvalidation"]
    resources = ["arn:aws:cloudfront::${data.aws_caller_identity.current.account_id}:distribution/*"]
  }

  statement {
    sid     = "WalletFacts"
    actions = ["ssm:GetParameter"]
    resources = [
      "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/staging/facts/web-wallet/bucket",
      "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/staging/facts/web-wallet/distribution-id",
    ]
  }
}

module "maintenance" {
  source = "../../modules/lib/github-oidc-role"

  env              = "staging"
  role_name        = "github-actions-maintenance-staging"
  repo             = var.github_repo
  sub_claim_prefix = var.github_sub_claim_prefix
  allowed_refs     = ["environment:maintenance-staging"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn
  inline_policy_json         = data.aws_iam_policy_document.maintenance.json

  tags = { githubRepo = var.github_repo }
}
