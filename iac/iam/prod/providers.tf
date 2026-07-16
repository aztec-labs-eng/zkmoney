terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }
}

# Run with prod-account credentials (AWS_PROFILE or var.aws_profile).
provider "aws" {
  region  = var.aws_region
  profile = var.aws_profile

  default_tags {
    tags = {
      env       = "prod"
      project   = "obsidion-wallet"
      managedBy = "terraform"
      component = "iam"
    }
  }
}
