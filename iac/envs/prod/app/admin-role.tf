# admin-role.tf — GitHub Actions OIDC admin role for prod (formerly the standalone
# iac/iam/prod root). Trust is scoped to the production-environment OIDC subject,
# which GitHub stamps only after required-reviewer approval — a bare `refs/tags/v*`
# subject would let any tag-push job that omits `environment:` assume this role.

locals {
  env = "prod"
}

data "aws_iam_openid_connect_provider" "github" {
  count = var.oidc_provider_arn == null ? 1 : 0
  url   = "https://token.actions.githubusercontent.com"
}

resource "aws_iam_policy" "admin_boundary" {
  name        = "github-actions-admin-${local.env}-boundary"
  description = "Permissions boundary for the ${local.env} GitHub OIDC admin role."

  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Sid = "AllowAll", Effect = "Allow", Action = "*", Resource = "*" }]
  })
}

module "oidc" {
  source = "../../../modules/lib/github-oidc-role"

  env       = local.env
  role_name = "github-actions-admin-${local.env}"
  repo      = var.github_repo

  allowed_refs = ["environment:production"]

  create_oidc_provider = false
  existing_oidc_provider_arn = (
    var.oidc_provider_arn != null
    ? var.oidc_provider_arn
    : data.aws_iam_openid_connect_provider.github[0].arn
  )

  permissions_boundary_arn = aws_iam_policy.admin_boundary.arn
  managed_policy_arns      = ["arn:aws:iam::aws:policy/AdministratorAccess"]

  tags = { githubRepo = var.github_repo }
}

output "oidc_role_arn" {
  description = "Prod admin role ARN. Set as AWS_DEPLOY_ROLE_PROD (used by deploy-prod.yml)."
  value       = module.oidc.role_arn
}
