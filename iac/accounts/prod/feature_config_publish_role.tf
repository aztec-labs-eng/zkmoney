data "aws_iam_policy_document" "feature_config_publish" {
  statement {
    sid       = "FeatureObject"
    actions   = ["s3:PutObject"]
    resources = ["arn:aws:s3:::obsidion-prod-config-service/features/v6/current.json"]
  }

  statement {
    sid     = "ConfigFacts"
    actions = ["ssm:GetParameter"]
    resources = [
      "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/prod/facts/config-service/bucket",
      "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/prod/facts/config-service/distribution-id",
    ]
  }

  statement {
    sid       = "ConfigInvalidation"
    actions   = ["cloudfront:CreateInvalidation"]
    resources = ["arn:aws:cloudfront::${data.aws_caller_identity.current.account_id}:distribution/*"]
  }
}

module "feature_config_publish" {
  source = "../../modules/lib/github-oidc-role"

  env              = "prod"
  role_name        = "github-actions-feature-config-prod"
  repo             = var.github_repo
  sub_claim_prefix = var.github_sub_claim_prefix
  allowed_refs     = ["environment:cdn-production"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn
  inline_policy_json         = data.aws_iam_policy_document.feature_config_publish.json

  tags = { githubRepo = var.github_repo, env = "prod" }
}
