# Shared provider/backend setup for core account-level infrastructure — the zk.money
# DNS zone (dns.tf) and the core-infra GitHub OIDC roles (oidc_roles.tf) in one root.
# Previously two separate roots (iac/envs/prod/core/dns, iac/envs/prod/core/oidc) with their own
# state; merged here because the split forced oidc_roles.tf into an awkward cross-root
# terraform_remote_state read just to learn the DNSSEC key's own ARN — a plain resource
# reference now that both live in the same state. Lives under iac/envs/prod/app/ (not its
# own iac/envs/prod/core/ tier directory) because it shares prod's AWS account — it is still
# not part of prod's own root/state; own backend key, own CI (upgrade-core.yml), own
# OIDC roles, entirely separate from github-actions-admin-prod.

terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }

  backend "s3" {
    bucket       = "obsidion-tfstate"
    key          = "iac/envs/prod/core/terraform.tfstate"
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
