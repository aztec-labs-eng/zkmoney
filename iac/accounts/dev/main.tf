terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }

  backend "s3" {
    bucket       = "zkmoney-tfstate-dev"
    key          = "iac/envs/dev/accounts/terraform.tfstate"
    region       = "eu-west-2"
    use_lockfile = true
    encrypt      = true
  }
}

provider "aws" {
  region = var.aws_region
  default_tags {
    tags = {
      env       = "dev"
      project   = "obsidion-wallet"
      managedBy = "terraform"
    }
  }
}

data "aws_caller_identity" "current" {}
