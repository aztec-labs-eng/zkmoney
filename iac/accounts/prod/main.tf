# The zk.money DNS zone and the infra-core OIDC roles share one root deliberately: oidc_roles.tf
# references the DNSSEC key ARN directly, which a split would turn into a cross-root
# terraform_remote_state read. Shares prod's AWS account but nothing of the prod tier's state
# (iac/deployment as prod).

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
