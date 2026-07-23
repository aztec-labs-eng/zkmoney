locals {
  env = "prod"
}

# Account-wide GitHub OIDC provider: create when greenfield, else look up.
resource "aws_iam_openid_connect_provider" "github" {
  count           = var.create_oidc_provider ? 1 : 0
  url             = "https://token.actions.githubusercontent.com"
  client_id_list  = ["sts.amazonaws.com"]
  thumbprint_list = ["6938fd4d98bab03faadb97b34396831e3780aea1"]
}

data "aws_iam_openid_connect_provider" "github" {
  count = var.create_oidc_provider ? 0 : 1
  url   = "https://token.actions.githubusercontent.com"
}

locals {
  oidc_provider_arn = var.create_oidc_provider ? aws_iam_openid_connect_provider.github[0].arn : data.aws_iam_openid_connect_provider.github[0].arn
}

resource "aws_iam_policy" "boundary" {
  name        = "github-actions-admin-${local.env}-boundary"
  description = "Permissions boundary for the ${local.env} GitHub OIDC admin role."

  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Sid = "AllowAll", Effect = "Allow", Action = "*", Resource = "*" }]
  })
}

module "admin_role" {
  source = "../modules/oidc-role"

  role_name = "github-actions-admin-${local.env}"
  repo      = var.github_repo
  # Trust only the production-environment OIDC subject, which GitHub stamps only
  # after required-reviewer approval. A bare `refs/tags/v*` subject would let any
  # tag-push job that omits `environment:` assume this admin role with no gate.
  allowed_refs = ["environment:production"]

  oidc_provider_arn        = local.oidc_provider_arn
  permissions_boundary_arn = aws_iam_policy.boundary.arn
  managed_policy_arns      = ["arn:aws:iam::aws:policy/AdministratorAccess"]

  tags = { githubRepo = var.github_repo }
}
