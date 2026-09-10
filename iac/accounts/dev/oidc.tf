# ─── CI OIDC role for the dev tier ───────────────────────────────────────────
#
#   github-actions-admin-dev — AdministratorAccess, trust environment:dev. Every credentialed dev
#     job: terraform apply, backend deploy, contracts deploy, config-profile publish, add_aud.
#     What gates it is the GitHub `dev` environment's deployment branch policy plus CODEOWNERS on
#     /iac/, not an enumerated policy — same reasoning as staging (iac/accounts/staging/oidc.tf).
#
# No plan role here: ci-infra.yml plans staging only, which PR-proves the shared module code. Add
# one when a pull request actually needs a dev-account plan.
#
# The launch campaign's dev environment keeps its own narrow launch-campaign-ci-deploy-dev role
# (iac/launch-campaign/oidc.tf) — this role is the wallet tier's.

# The account already carries a provider (created by iac/launch-campaign as dev); one per URL per
# account, so look it up rather than create a second.
data "aws_iam_openid_connect_provider" "github" {
  count = var.oidc_provider_arn == null ? 1 : 0
  url   = "https://token.actions.githubusercontent.com"
}

locals {
  oidc_provider_arn = var.oidc_provider_arn != null ? var.oidc_provider_arn : data.aws_iam_openid_connect_provider.github[0].arn
}

# Not an actual ceiling — a no-op AllowAll boundary matching the staging and prod admin roles',
# pending a real restriction.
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

  env       = local.env
  role_name = "github-actions-admin-dev"
  repo      = var.github_repo

  # Branch eligibility is the `dev` environment's deployment branch policy in repo settings, not IaC.
  allowed_refs = ["environment:dev"]

  # Contract deployment restores, updates, and publishes one registry slot under one credential set.
  max_session_duration = 7200

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  permissions_boundary_arn = aws_iam_policy.admin_boundary.arn
  managed_policy_arns      = ["arn:aws:iam::aws:policy/AdministratorAccess"]

  tags = { githubRepo = var.github_repo }
}
