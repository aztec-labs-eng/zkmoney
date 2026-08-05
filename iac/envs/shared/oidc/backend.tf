# Remote state for the shared-infra CI role. Lives in the same untiered
# account bucket as the roots it grants access to (iac/envs/shared/*) — this
# root has no AWS account of its own; it defines a role inside the same
# account iac/envs/shared/dns already applies against (the prod account).
terraform {
  backend "s3" {
    bucket       = "obsidion-tfstate"
    key          = "iac/envs/shared/oidc/terraform.tfstate"
    region       = "eu-west-2"
    use_lockfile = true
    encrypt      = true
  }
}
