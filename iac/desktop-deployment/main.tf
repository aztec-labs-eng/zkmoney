# One root, two tiers: `-var environment=staging|prod` selects the account, the zone and the bucket
# name (environment.tf). Run with the matching account's credentials — the caller-identity interlock
# in environment.tf refuses a mismatch before anything is planned.
#
# Separate from iac/deployment on purpose: the download CDN shares nothing with the backend tier (no
# VPC, ALB, RDS or container), and publishing installers must not wait on — or risk — a backend
# apply.

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  # Partial configuration — only the invariants live here. init injects the per-environment rest:
  #   terraform init \
  #     -backend-config=bucket=obsidion-tfstate-<env> \
  #     -backend-config=key=iac/envs/<env>/desktop/terraform.tfstate
  backend "s3" {
    region       = "eu-west-2"
    use_lockfile = true
    encrypt      = true
  }
}

provider "aws" {
  region  = var.aws_region
  profile = var.aws_profile

  default_tags {
    tags = {
      env       = var.environment
      project   = "obsidion-wallet"
      managedBy = "terraform"
    }
  }
}

# CloudFront ACM certs must live in us-east-1.
provider "aws" {
  alias   = "us_east_1"
  region  = "us-east-1"
  profile = var.aws_profile

  default_tags {
    tags = {
      env       = var.environment
      project   = "obsidion-wallet"
      managedBy = "terraform"
    }
  }
}
