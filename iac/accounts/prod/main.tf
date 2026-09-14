# The zk.money DNS zone (dns.tf) and the prod deploy role (deploy-role.tf). Shares prod's AWS
# account but nothing of the prod tier's state (iac/zkmoney-app as prod). Applied from a
# workstation — no CI job reaches this root.

terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }

  backend "s3" {
    bucket       = "obsidion-tfstate"
    key          = "iac/envs/prod/core/terraform.tfstate" # deliberately ≠ this root's path — changing it orphans the existing state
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

# Route 53 DNSSEC key-signing keys can only use KMS keys in us-east-1.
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

data "aws_iam_openid_connect_provider" "github" {
  count = var.oidc_provider_arn == null ? 1 : 0
  url   = "https://token.actions.githubusercontent.com"
}

locals {
  oidc_provider_arn = var.oidc_provider_arn != null ? var.oidc_provider_arn : data.aws_iam_openid_connect_provider.github[0].arn
}
