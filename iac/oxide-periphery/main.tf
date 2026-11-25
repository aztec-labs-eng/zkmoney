terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  # Partial configuration. init injects the tier's state bucket and the target's key (README.md).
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
      env             = local.tier
      peripheryTarget = var.environment
      project         = "obsidion-wallet"
      managedBy       = "terraform"
    }
  }
}
