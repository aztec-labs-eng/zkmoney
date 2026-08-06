# main.tf — root config for the prod tier: Terraform settings, S3 backend, and
# the AWS providers. Run with prod-account credentials (AWS_PROFILE or
# var.aws_profile). Resources live in the other *.tf files.

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.0"
    }
  }

  backend "s3" {
    bucket       = "obsidion-tfstate-prod"
    key          = "iac/envs/prod/app/terraform.tfstate"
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
      env       = "prod"
      project   = "obsidion-wallet"
      managedBy = "terraform"
    }
  }
}

# CloudFront ACM certs (and CloudFront-scoped WAF ACLs) must live in us-east-1
# regardless of the primary region. Same prod account/profile.
provider "aws" {
  alias   = "us_east_1"
  region  = "us-east-1"
  profile = var.aws_profile

  default_tags {
    tags = {
      env       = "prod"
      project   = "obsidion-wallet"
      managedBy = "terraform"
    }
  }
}
