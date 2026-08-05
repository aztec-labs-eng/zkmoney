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
      env       = "shared"
      project   = "obsidion-wallet"
      managedBy = "terraform"
    }
  }
}

# Route 53 DNSSEC key-signing keys can ONLY use KMS keys in us-east-1,
# regardless of the primary region (hard AWS constraint, same flavor as
# CloudFront ACM certs).
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"
  default_tags {
    tags = {
      env       = "shared"
      project   = "obsidion-wallet"
      managedBy = "terraform"
    }
  }
}
