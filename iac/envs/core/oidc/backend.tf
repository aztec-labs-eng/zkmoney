# Remote state for the core-infra CI role. Lives in the same untiered
# account bucket as the roots it grants access to (iac/envs/core/*) — this
# root has no AWS account of its own; it defines a role inside the same
# account iac/envs/core/dns already applies against (the prod account).
terraform {
  backend "s3" {
    bucket       = "obsidion-tfstate"
    key          = "iac/envs/core/oidc/terraform.tfstate"
    region       = "eu-west-2"
    use_lockfile = true
    encrypt      = true
  }
}
