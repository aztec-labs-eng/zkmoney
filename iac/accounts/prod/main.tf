# Prod account-level infrastructure — the zk.money DNS zone (dns.tf) and the infra-core
# GitHub OIDC roles (oidc_roles.tf) in one root. One root/state deliberately: oidc_roles.tf
# references the DNSSEC key's ARN as a plain resource reference, which a split would turn
# into a cross-root terraform_remote_state read. Shares prod's AWS account but nothing of
# iac/envs/prod/app's root/state — own backend key, own CI jobs, own OIDC roles, entirely
# separate from github-actions-admin-prod.

terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }

  backend "s3" {
    bucket       = "obsidion-tfstate"
    key          = "iac/envs/prod/core/terraform.tfstate" # deliberately ≠ this root's path — changing it orphans the existing state
    region       = "eu-west-2"
    use_lockfile = true
    encrypt      = true
  }
}

provider "aws" {
  region = var.aws_region
  default_tags {
    tags = {
      env       = "core"
      project   = "obsidion-wallet"
      managedBy = "terraform"
    }
  }
}

# Route 53 DNSSEC key-signing keys can ONLY use KMS keys in us-east-1, regardless of
# the primary region (hard AWS constraint, same flavor as CloudFront ACM certs).
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"
  default_tags {
    tags = {
      env       = "core"
      project   = "obsidion-wallet"
      managedBy = "terraform"
    }
  }
}

data "aws_caller_identity" "current" {}
