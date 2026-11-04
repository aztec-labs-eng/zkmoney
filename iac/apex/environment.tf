variable "environment" {
  description = "Which tier's apex this run shapes. No default — every invocation says which."
  type        = string

  validation {
    condition     = var.environment == "prod"
    error_message = "environment must be \"prod\"."
  }
}

# `-var environment=<x>` against another tier's credentials must die before anything is planned.
data "aws_caller_identity" "current" {
  lifecycle {
    postcondition {
      condition     = self.account_id == "478111025638"
      error_message = "Credentials are for account ${self.account_id}, which is not the ${var.environment} account."
    }
  }
}

locals {
  domain = "zk.money"
}

data "aws_route53_zone" "apex" {
  name = local.domain
}

module "apex_tier" {
  source = "../modules/apex-tier"
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }

  hosts       = [local.domain, "www.${local.domain}"]
  zone_id     = data.aws_route53_zone.apex.zone_id
  wallet_host = "wallet.${local.domain}"
  comment     = "zk.money + www: short links and everything else to the wallet"
  # The prod tier's *.zk.money certificate publishes the apex's validation record.
  skip_validation_names = [local.domain]
  hosts_live            = true
}
