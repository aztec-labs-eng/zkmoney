# The prod periphery role trusts the observer and the tag-only release environments.
# AdministratorAccess under its own boundary (oxide_periphery_deploy_boundary.tf), not the app's: the pipeline also
# applies the periphery Terraform root.
module "oxide_periphery_deploy" {
  source   = "../../modules/lib/github-oidc-role"
  for_each = toset(["prod"])

  env              = "oxide-periphery-${each.key}"
  role_name        = "github-actions-oxide-periphery-${each.key}"
  repo             = var.github_repo
  sub_claim_prefix = var.github_sub_claim_prefix

  allowed_refs = ["environment:oxide-periphery-${each.key}", "environment:periphery-production"]

  max_session_duration = 7200

  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn

  permissions_boundary_arn = aws_iam_policy.oxide_periphery_deploy_boundary.arn
  managed_policy_arns      = ["arn:aws:iam::aws:policy/AdministratorAccess"]

  tags = { githubRepo = var.github_repo }
}
