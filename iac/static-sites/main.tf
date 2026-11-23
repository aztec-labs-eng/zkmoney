terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  # init supplies the environment-specific bucket and key, as in zkmoney-app.
  backend "s3" {
    region       = "eu-west-2"
    use_lockfile = true
    encrypt      = true
  }
}

locals {
  production = var.environment == "prod"
}

provider "aws" {
  region              = var.aws_region
  profile             = var.aws_profile
  allowed_account_ids = [var.environment == "prod" ? "478111025638" : "482881544723"]

  default_tags {
    tags = {
      env       = var.environment
      project   = "obsidion-wallet"
      managedBy = "terraform"
    }
  }
}

provider "aws" {
  alias               = "us_east_1"
  region              = "us-east-1"
  profile             = var.aws_profile
  allowed_account_ids = [local.production ? "478111025638" : "482881544723"]
}

module "auth_web" {
  count                      = local.production ? 1 : 0
  source                     = "../modules/lib/static-site"
  bucket_name                = "obsidion-prod-auth-web"
  aliases                    = ["auth.zk.money"]
  acm_certificate_arn        = data.aws_acm_certificate.auth_web[0].arn
  http_version               = "http2"
  response_headers_policy_id = aws_cloudfront_response_headers_policy.auth_web[0].id
}
