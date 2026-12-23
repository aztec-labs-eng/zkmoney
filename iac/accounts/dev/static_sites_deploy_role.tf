# Publishes the flow docs (iac/websites/flow-docs.tf).
data "aws_iam_policy_document" "static_sites" {
  statement {
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::obsidion-dev-flow-docs"]
  }

  statement {
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = ["arn:aws:s3:::obsidion-dev-flow-docs/*"]
  }

  statement {
    actions   = ["ssm:GetParameter"]
    resources = ["arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/dev/facts/static-sites/flow-docs/*"]
  }

  statement {
    actions   = ["cloudfront:CreateInvalidation"]
    resources = ["arn:aws:cloudfront::${data.aws_caller_identity.current.account_id}:distribution/*"]
  }
}

module "static_sites" {
  source = "../../modules/lib/github-oidc-role"

  env              = "dev"
  role_name        = "github-actions-static-sites-dev"
  repo             = var.github_repo
  sub_claim_prefix = var.github_sub_claim_prefix
  allowed_refs     = ["environment:sites-dev"]

  existing_oidc_provider_arn = local.oidc_provider_arn
  inline_policy_json         = data.aws_iam_policy_document.static_sites.json

  tags = { githubRepo = var.github_repo }
}

output "static_sites_role_arn" {
  description = "Set as AWS_ROLE_ARN in the sites-dev GitHub environment."
  value       = module.static_sites.role_arn
}
