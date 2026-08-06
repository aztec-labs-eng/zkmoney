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
      env       = "staging"
      project   = "obsidion-wallet"
      managedBy = "terraform"
    }
  }
}

# CloudFront ACM certs AND CloudFront-scoped WAF ACLs must live in us-east-1
# regardless of the primary region.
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
