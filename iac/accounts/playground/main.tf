terraform {
  required_version = ">= 1.10"
  required_providers { aws = { source = "hashicorp/aws", version = "~> 6.0" } }
  backend "s3" {
    region       = "eu-west-2"
    use_lockfile = true
    encrypt      = true
  }
}
variable "aws_account_id" {
  type    = string
  default = "537528034684"
}
variable "existing_oidc_provider_arn" {
  default = "arn:aws:iam::537528034684:oidc-provider/token.actions.githubusercontent.com"
  type    = string
}
variable "github_repo" { default = "aztec-labs-eng/obsidion-wallet" }
provider "aws" { region = "eu-west-2" }
data "aws_caller_identity" "current" {
  lifecycle {
    postcondition {
      condition     = self.account_id == var.aws_account_id
      error_message = "Credentials do not belong to the playground account."
    }
  }
}
resource "aws_route53_zone" "playground" {
  name = "playground.zk.money"
  lifecycle { prevent_destroy = true }
}
module "deploy_role" {
  source                     = "../../modules/lib/github-oidc-role"
  env                        = "playground"
  role_name                  = "github-actions-admin-playground"
  repo                       = var.github_repo
  allowed_refs               = ["environment:playground"]
  max_session_duration       = 7200
  create_oidc_provider       = var.existing_oidc_provider_arn == null
  existing_oidc_provider_arn = var.existing_oidc_provider_arn
  managed_policy_arns        = ["arn:aws:iam::aws:policy/AdministratorAccess"]
}
output "name_servers" { value = aws_route53_zone.playground.name_servers }
output "deploy_role_arn" { value = module.deploy_role.role_arn }
