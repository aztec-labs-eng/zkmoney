variable "environment" {
  description = "Which tier's websites this run shapes: dev, staging or prod. No default — every invocation says which."
  type        = string

  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "environment must be \"dev\", \"staging\" or \"prod\"."
  }
}

# `-var environment=<x>` against another tier's credentials must die before anything is planned.
data "aws_caller_identity" "current" {
  lifecycle {
    postcondition {
      condition     = self.account_id == local.account_id
      error_message = "Credentials are for account ${self.account_id}, which is not the ${var.environment} account."
    }
  }
}

locals {
  production = var.environment == "prod"
  account_id = { dev = "537528034684", staging = "482881544723", prod = "478111025638" }[var.environment]
  domain     = { dev = "dev.zk.money", staging = "staging.zk.money", prod = "zk.money" }[var.environment]
  # Dev's apex serves passkeys and short links only; dev has no download or docs hosts.
  desktop_download_web = var.environment != "dev"
}

data "aws_route53_zone" "apex" {
  name = local.domain
}
