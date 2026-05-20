terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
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

# CloudFront ACM certs MUST live in us-east-1 regardless of the primary
# region. The aliased provider is used only for the dev edge cert; every
# other resource (EC2, EIP, security group, Secrets Manager, IAM, Route 53)
# stays on var.aws_region (eu-west-2).
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"
  default_tags {
    tags = {
      env       = "dev"
      project   = "obsidion-wallet"
      managedBy = "terraform"
    }
  }
}
