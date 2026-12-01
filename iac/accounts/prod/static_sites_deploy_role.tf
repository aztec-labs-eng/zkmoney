locals {
  faucet_function_arn = "arn:aws:lambda:${var.aws_region}:${data.aws_caller_identity.current.account_id}:function:obsidion-prod-web-faucet"
}

module "static_sites" {
  source = "../../modules/lib/github-oidc-role"

  env                        = "prod"
  role_name                  = "github-actions-static-sites-prod"
  repo                       = var.github_repo
  sub_claim_prefix           = var.github_sub_claim_prefix
  allowed_refs               = ["environment:sites-production"]
  existing_oidc_provider_arn = local.oidc_provider_arn

  inline_policy_json = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = ["s3:ListBucket"]
        Resource = [
          "arn:aws:s3:::zk-money-apex-site",
          "arn:aws:s3:::obsidion-prod-desktop-download-web",
          "arn:aws:s3:::obsidion-prod-auth-web",
        ]
      },
      {
        Effect = "Allow"
        Action = ["s3:PutObject"]
        Resource = [
          "arn:aws:s3:::zk-money-apex-site/*",
          "arn:aws:s3:::obsidion-prod-desktop-download-web/*",
          "arn:aws:s3:::obsidion-prod-auth-web/*",
        ]
      },
      {
        Effect = "Allow"
        Action = ["s3:DeleteObject"]
        Resource = [
          "arn:aws:s3:::obsidion-prod-desktop-download-web/*",
          "arn:aws:s3:::obsidion-prod-auth-web/*",
        ]
      },
      {
        Effect = "Allow"
        Action = ["ssm:GetParameter"]
        Resource = [
          "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/prod/facts/static-sites/*",
          "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/obsidion/prod/facts/apex/*",
        ]
      },
      {
        Effect   = "Allow"
        Action   = ["lambda:UpdateFunctionCode", "lambda:PublishVersion"]
        Resource = [local.faucet_function_arn]
      },
      {
        Effect   = "Allow"
        Action   = ["lambda:GetFunctionConfiguration"]
        Resource = ["${local.faucet_function_arn}:*"]
      },
      {
        Effect   = "Allow"
        Action   = ["lambda:GetAlias", "lambda:UpdateAlias"]
        Resource = [local.faucet_function_arn, "${local.faucet_function_arn}:live"]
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
  description = "Set as AWS_ROLE_ARN in the sites-production GitHub environment."
  value       = module.static_sites.role_arn
}
