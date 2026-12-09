module "playground" {
  source                     = "../../modules/lib/github-oidc-role"
  env                        = "playground"
  role_name                  = "github-actions-admin-plyg"
  repo                       = var.github_repo
  sub_claim_prefix           = var.github_sub_claim_prefix
  allowed_refs               = ["environment:playground"]
  max_session_duration       = 7200
  create_oidc_provider       = false
  existing_oidc_provider_arn = local.oidc_provider_arn
  managed_policy_arns        = ["arn:aws:iam::aws:policy/AdministratorAccess"]
  tags                       = { env = "playground", githubRepo = var.github_repo }
}

moved {
  from = module.plyg_deploy_role
  to   = module.playground
}
