# One root, four Oxide environments: `-var environment=v6-dev|devnext|v6-staging|v6-prod` selects every
# per-environment value (environment.tf). Run it with the credentials of the tier account the
# environment lives in; the caller-identity interlock refuses any other account before planning.

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  # Partial configuration. init injects the tier's state bucket and the environment's key (README.md).
  backend "s3" {
    region       = "eu-west-2"
    use_lockfile = true
    encrypt      = true
  }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      env              = local.tier
      oxideEnvironment = var.environment
      project          = "obsidion-wallet"
      managedBy        = "terraform"
    }
  }
}
