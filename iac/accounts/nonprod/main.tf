# main.tf — root config for the staging account root: Terraform settings, S3 backend, and the AWS
# providers. Resources live in dnssec.tf (DNSSEC signing) and oidc.tf (the three CI OIDC roles).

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

# CloudFront ACM certs AND CloudFront-scoped WAF ACLs must live in us-east-1
# regardless of the primary region. Kept here (unused by this root's own
# resources) for parity with app/providers.tf — DNSSEC's KMS key is the one
# resource in this root that actually uses it.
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

# Duplicated from app/main.tf's locals block — trivial string derivation, no
# downside to declaring it in both roots (same rationale as each root having
# its own `data "aws_route53_zone" "service"` lookup). Every ARN pattern in
# oidc.tf that scopes app's resources by name is built from this.
locals {
  env         = "staging"
  name_prefix = "obsidion-${local.env}"

  # Must match iac/envs/staging/app's derivation — oidc.tf builds the publish policy's ARN from it.
  config_service_bucket_name = coalesce(var.config_service_bucket_name, "${local.name_prefix}-config-service")
}
