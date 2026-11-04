variable "environment" {
  description = "Which tier's apex this run shapes: staging or prod. No default — every invocation says which."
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
  domain     = var.environment == "prod" ? "zk.money" : "staging.zk.money"
  serve_site = var.environment == "staging"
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

  hosts       = var.environment == "prod" ? [local.domain, "www.${local.domain}"] : [local.domain]
  zone_id     = data.aws_route53_zone.apex.zone_id
  wallet_host = "wallet.${local.domain}"
  comment     = var.environment == "prod" ? "zk.money + www: short links and everything else to the wallet" : "${local.domain}: short links and the site"
  # The prod tier's *.zk.money certificate publishes the apex's validation record.
  skip_validation_names = var.environment == "prod" ? [local.domain] : []
  # Staging's apex stays on the wallet distribution until zkmoney-app releases it.
  hosts_live = var.environment == "prod"
  serve_site = local.serve_site
  # Android shells that may use staging's passkeys (Digital Asset Links on the RP apex): the
  # Android POC's debug signing key. Mirrors web_wallet_android_apps in iac/zkmoney-app.
  android_apps = var.environment == "staging" ? [
    {
      package_name             = "money.zk.android.poc"
      sha256_cert_fingerprints = ["DB:18:96:84:F2:5A:52:F5:CB:42:C9:E7:9F:01:EB:5D:64:D2:D9:F4:72:66:DC:46:4D:2D:35:B7:7A:EF:C9:51"]
    },
  ] : []
}
