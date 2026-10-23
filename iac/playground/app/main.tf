terraform {
  required_version = ">= 1.10"
  required_providers {
    aws    = { source = "hashicorp/aws", version = "~> 6.0" }
    random = { source = "hashicorp/random", version = "~> 3.0" }
  }
  backend "s3" {
    region       = "eu-west-2"
    use_lockfile = true
    encrypt      = true
  }
}
variable "aws_account_id" { type = string }
variable "aws_region" { default = "eu-west-2" }
provider "aws" {
  region = var.aws_region
  default_tags { tags = { env = "playground", project = "obsidion-wallet", managedBy = "terraform" } }
}
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"
  default_tags { tags = { env = "playground", project = "obsidion-wallet", managedBy = "terraform" } }
}
data "aws_caller_identity" "current" {
  lifecycle {
    postcondition {
      condition     = self.account_id == var.aws_account_id
      error_message = "Credentials do not belong to the configured playground account."
    }
  }
}
