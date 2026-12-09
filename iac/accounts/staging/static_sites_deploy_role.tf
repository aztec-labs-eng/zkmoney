module "static_sites" {
  source = "../../modules/lib/github-oidc-role"

  env                        = "staging"
  role_name                  = "github-actions-static-sites-staging"
  repo                       = var.github_repo
  sub_claim_prefix           = var.github_sub_claim_prefix
  allowed_refs               = ["environment:sites-staging"]
  existing_oidc_provider_arn = local.oidc_provider_arn

  inline_policy_json = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = ["s3:ListBucket"]
        Resource = [
          "arn:aws:s3:::staging-zk-money-apex-site",
          "arn:aws:s3:::obsidion-staging-desktop-download-web",
        ]
      },
      {
        Effect = "Allow"
        Action = ["s3:PutObject"]
        Resource = [
          "arn:aws:s3:::staging-zk-money-apex-site/*",
          "arn:aws:s3:::obsidion-staging-desktop-download-web/*",
        ]
      },
      {
        Effect = "Allow"
        Action = ["s3:DeleteObject"]
        Resource = [
          "arn:aws:s3:::obsidion-staging-desktop-download-web/*",
        ]
      },
      {
        Effect = "Allow"
        Action = ["ssm:GetParameter"]
        Resource = [
          "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/staging/facts/static-sites/*",
          "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/staging/facts/apex/*",
        ]
      },
      {
        Effect   = "Allow"
        Action   = ["cloudfront:CreateInvalidation"]
        Resource = ["arn:aws:cloudfront::${data.aws_caller_identity.current.account_id}:distribution/*"]
      },
    ]
  })
}

output "static_sites_role_arn" {
  description = "Set as AWS_ROLE_ARN in the sites-staging GitHub environment."
  value       = module.static_sites.role_arn
}
