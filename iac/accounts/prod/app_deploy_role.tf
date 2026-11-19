# No-op boundary for the prod admin role, pending a real ceiling.
resource "aws_iam_policy" "deploy_boundary" {
  name        = "github-actions-admin-prod-boundary"
  description = "Permissions boundary for the prod GitHub OIDC admin role."

  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Sid = "AllowAll", Effect = "Allow", Action = "*", Resource = "*" }]
  })

  # Keep production tags under the account root's core defaults.
  tags = { env = "prod" }
}

module "deploy" {
  source = "../../modules/lib/github-oidc-role"

  env              = "prod"
  role_name        = "github-actions-admin-prod"
  repo             = var.github_repo
  sub_claim_prefix = var.github_sub_claim_prefix

  # The environment subject excludes tag-push jobs that omit environment.
  allowed_refs = ["environment:production"]

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  permissions_boundary_arn = aws_iam_policy.deploy_boundary.arn
  managed_policy_arns      = ["arn:aws:iam::aws:policy/AdministratorAccess"]

  tags = { githubRepo = var.github_repo, env = "prod" }
}

moved {
  from = aws_iam_policy.deploy_admin_boundary
  to   = aws_iam_policy.deploy_boundary
}

moved {
  from = module.deploy_oidc
  to   = module.deploy
}
