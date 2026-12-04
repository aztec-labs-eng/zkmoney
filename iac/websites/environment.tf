variable "environment" {
  description = "Which tier's websites this run shapes: staging or prod. No default — every invocation says which."
  type        = string

  validation {
    condition     = contains(["staging", "prod"], var.environment)
    error_message = "environment must be \"staging\" or \"prod\"."
  }
}

# `-var environment=<x>` against another tier's credentials must die before anything is planned.
data "aws_caller_identity" "current" {
  lifecycle {
    postcondition {
      condition     = self.account_id == (var.environment == "prod" ? "478111025638" : "482881544723")
      error_message = "Credentials are for account ${self.account_id}, which is not the ${var.environment} account."
    }
  }
}

locals {
  production = var.environment == "prod"
  domain     = local.production ? "zk.money" : "staging.zk.money"
}

data "aws_route53_zone" "apex" {
  name = local.domain
}
