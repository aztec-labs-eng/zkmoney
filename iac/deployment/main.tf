# One root, three tiers: `-var environment=dev|staging|prod` selects every per-tier value
# (environment.tf). Run with the matching account's credentials — the caller-identity interlock in
# environment.tf refuses a mismatch before anything is planned.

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

  # Partial configuration — only the invariants live here. init injects the per-environment
  # rest (each tier keeps its pre-consolidation state path; migrating the keys is a separate,
  # optional change). The bucket name is not derivable — dev's predates the obsidion- prefix, so
  # iac/scripts/tf.sh and .github/scripts/tf-{plan,apply}.sh carry the same explicit mapping:
  #   terraform init \
  #     -backend-config=bucket=<obsidion-tfstate-staging|obsidion-tfstate-prod|zkmoney-tfstate-dev> \
  #     -backend-config=key=iac/envs/<env>/app/terraform.tfstate
  backend "s3" {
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
      env       = var.environment
      project   = "obsidion-wallet"
      managedBy = "terraform"
    }
  }
}

# CloudFront ACM certs and CloudFront-scoped WAF ACLs must live in us-east-1.
provider "aws" {
  alias   = "us_east_1"
  region  = "us-east-1"
  profile = var.aws_profile

  default_tags {
    tags = {
      env       = var.environment
      project   = "obsidion-wallet"
      managedBy = "terraform"
    }
  }
}
