# The Oxide periphery's pipeline, one role per Oxide environment in this account. Each trusts only its own
# GitHub environment, whose required reviewers hold every run until that environment's switch-over.
# AdministratorAccess like the app deploy role: the pipeline also applies the services' Terraform roots.
module "oxide_periphery_deploy" {
  source   = "../../modules/lib/github-oidc-role"
  for_each = toset(["v6-dev", "devnext"])

  env       = "oxide-periphery-${each.key}"
  role_name = "github-actions-oxide-periphery-${each.key}"
  repo      = var.github_repo

  allowed_refs = ["environment:oxide-periphery-${each.key}"]

  max_session_duration = 7200

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  permissions_boundary_arn = aws_iam_policy.deploy_boundary.arn
  managed_policy_arns      = ["arn:aws:iam::aws:policy/AdministratorAccess"]

  tags = { githubRepo = var.github_repo }
}
