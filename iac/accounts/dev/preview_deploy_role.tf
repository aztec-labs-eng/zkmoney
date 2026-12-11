# Publishes and cleans up dev-backed wallet previews (the preview-dev label): previews/* in the dev
# wallet bucket and the facts the publish and cleanup scripts read. Preview publishes never
# invalidate, so the role has no CloudFront access.
data "aws_iam_policy_document" "preview" {
  statement {
    sid       = "PreviewObjects"
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = ["arn:aws:s3:::obsidion-dev-web-wallet/previews/*"]
  }

  statement {
    sid       = "PreviewPrefixList"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::obsidion-dev-web-wallet"]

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
      ] : "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/dev/facts/${fact}"
    ]
  }
}

module "preview" {
  source = "../../modules/lib/github-oidc-role"

  env              = "dev"
  role_name        = "github-actions-preview-dev"
  repo             = var.github_repo
  sub_claim_prefix = var.github_sub_claim_prefix
  allowed_refs     = ["environment:preview-deployments"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn
  inline_policy_json         = data.aws_iam_policy_document.preview.json

  tags = { githubRepo = var.github_repo }
}
