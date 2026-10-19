resource "aws_iam_openid_connect_provider" "github" {
  url             = "https://token.actions.githubusercontent.com"
  client_id_list  = ["sts.amazonaws.com"]
  thumbprint_list = ["6938fd4d98bab03faadb97b34396831e3780aea1"]
  tags            = { component = "launch-campaign" }

  lifecycle {
    prevent_destroy = true
  }
}

import {
  to = aws_iam_openid_connect_provider.github
  id = "arn:aws:iam::537528034684:oidc-provider/token.actions.githubusercontent.com"
}

resource "aws_iam_policy" "admin_boundary" {
  name        = "github-actions-admin-dev-boundary"
  description = "Permissions boundary for the dev GitHub OIDC admin role."

  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Sid = "AllowAll", Effect = "Allow", Action = "*", Resource = "*" }]
  })
}

module "admin" {
  source = "../../modules/lib/github-oidc-role"

  env       = "dev"
  role_name = "github-actions-admin-dev"
  repo      = var.github_repo

  allowed_refs = ["environment:dev", "environment:launch-campaign-dev"]

  max_session_duration = 7200

  create_oidc_provider       = false
  existing_oidc_provider_arn = aws_iam_openid_connect_provider.github.arn

  permissions_boundary_arn = aws_iam_policy.admin_boundary.arn
  managed_policy_arns      = ["arn:aws:iam::aws:policy/AdministratorAccess"]

  tags = { githubRepo = var.github_repo }
}
