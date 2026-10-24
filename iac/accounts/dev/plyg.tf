resource "aws_route53_zone" "plyg" {
  name = "plyg.zk.money"
  tags = { env = "playground" }
  lifecycle { prevent_destroy = true }
}

module "plyg_deploy_role" {
  source                     = "../../modules/lib/github-oidc-role"
  env                        = "playground"
  role_name                  = "github-actions-admin-plyg"
  repo                       = var.github_repo
  allowed_refs               = ["environment:playground"]
  max_session_duration       = 7200
  create_oidc_provider       = false
  existing_oidc_provider_arn = aws_iam_openid_connect_provider.github.arn
  managed_policy_arns        = ["arn:aws:iam::aws:policy/AdministratorAccess"]
  tags                       = { env = "playground", githubRepo = var.github_repo }
}
