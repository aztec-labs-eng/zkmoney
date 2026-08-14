terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }

  backend "s3" {
    bucket       = "obsidion-tfstate-staging"
    key          = "iac/envs/staging/core/terraform.tfstate" # deliberately ≠ this root's path — changing it orphans the existing state
    region       = "eu-west-2"
    use_lockfile = true
    encrypt      = true
  }
}

provider "aws" {
  region = var.aws_region
  default_tags {
    tags = {
      env       = "staging"
      project   = "obsidion-wallet"
      managedBy = "terraform"
    }
  }
}

# DNSSEC's KMS key must live in us-east-1.
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"
  default_tags {
    tags = {
      env       = "staging"
      project   = "obsidion-wallet"
      managedBy = "terraform"
    }
  }
}

data "aws_caller_identity" "current" {}

# Must match the backend-tier module's naming for the staging tier (iac/deployment,
# environment=staging) — oidc.tf's ARN patterns are built from these.
locals {
  env         = "staging"
  name_prefix = "obsidion-${local.env}"

  config_service_bucket_name = coalesce(var.config_service_bucket_name, "${local.name_prefix}-config-service")

  # Named here, not only in desktop-publish-role.tf: oidc.tf's infra policies grant the apply role
  # management of this one role by literal ARN.
  desktop_publish_role_name = "github-actions-desktop-publish-staging"
}
