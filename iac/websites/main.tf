# One root per tier's websites: `-var environment=<env>` selects every per-tier value (environment.tf).
#   terraform init \
#     -backend-config=bucket=obsidion-tfstate-<env> \
#     -backend-config=key=iac/envs/<env>/websites/terraform.tfstate

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  backend "s3" {
    region       = "eu-west-2"
    use_lockfile = true
    encrypt      = true
  }
}

provider "aws" {
  region              = var.aws_region
  profile             = var.aws_profile
  allowed_account_ids = [local.production ? "478111025638" : "482881544723"]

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
  alias               = "us_east_1"
  region              = "us-east-1"
  profile             = var.aws_profile
  allowed_account_ids = [local.production ? "478111025638" : "482881544723"]

  default_tags {
    tags = {
      env       = var.environment
      project   = "obsidion-wallet"
      managedBy = "terraform"
    }
  }
}
