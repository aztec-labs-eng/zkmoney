# No-op boundary for the staging admin role, pending a real ceiling.
resource "aws_iam_policy" "deploy_boundary" {
  name        = "github-actions-admin-staging-boundary"
  description = "Permissions boundary for the staging GitHub OIDC admin role."

  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Sid = "AllowAll", Effect = "Allow", Action = "*", Resource = "*" }]
  })
}

module "deploy" {
  source = "../../modules/lib/github-oidc-role"

  env              = local.env
  role_name        = "github-actions-admin-staging"
  repo             = var.github_repo
  sub_claim_prefix = var.github_sub_claim_prefix

  # Branch eligibility is each environment's deployment branch policy in repo settings, not IaC.
  allowed_refs = ["environment:staging"]

  # Contract deployment restores, updates, and publishes one registry slot under one credential set.
  max_session_duration = 7200

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  permissions_boundary_arn = aws_iam_policy.deploy_boundary.arn
  managed_policy_arns      = ["arn:aws:iam::aws:policy/AdministratorAccess"]

  tags = { githubRepo = var.github_repo }
}

moved {
  from = aws_iam_policy.admin_boundary
  to   = aws_iam_policy.deploy_boundary
}

moved {
  from = module.admin
  to   = module.deploy
}
