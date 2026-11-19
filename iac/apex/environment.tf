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
  domain = var.environment == "prod" ? "zk.money" : "staging.zk.money"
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
  comment     = var.environment == "prod" ? "zk.money + www: short links and the site" : "${local.domain}: short links and the site"
  # The tier's *.<zone> certificate (iac/zkmoney-app) publishes the apex's validation record.
  skip_validation_names = [local.domain]
  # Android apps that may use staging's passkeys (Digital Asset Links on the RP apex): the
  # Android POC, signed with its debug key, the mobile app's staging build, signed with the team's
  # staging key, and the keyboard prototype's Android app, signed with its debug key.
  android_apps = var.environment == "staging" ? [
    {
      package_name             = "money.zk.android.poc"
      sha256_cert_fingerprints = ["DB:18:96:84:F2:5A:52:F5:CB:42:C9:E7:9F:01:EB:5D:64:D2:D9:F4:72:66:DC:46:4D:2D:35:B7:7A:EF:C9:51"]
    },
    {
      package_name             = "money.zk.mobile.staging"
      sha256_cert_fingerprints = ["FA:AA:FD:87:90:EF:7C:B4:E5:9A:15:6C:41:DD:78:EE:54:6A:F2:7A:0E:28:E6:10:17:AE:F0:F2:B2:92:CA:D6"]
    },
    {
      package_name             = "money.zk.proto"
      sha256_cert_fingerprints = ["E5:45:34:DE:63:D9:44:B8:1E:96:A6:CD:9E:9F:94:1C:14:C6:65:3B:01:0A:E1:A8:07:AA:85:88:83:BC:74:EF"]
    },
  ] : []
  # iOS apps that may use staging's passkeys (web credentials on the RP apex): the keyboard
  # prototype's app and its keyboard extension, the mobile app's prototype build, and the mobile
  # app's store and staging builds.
  ios_apps = var.environment == "staging" ? [
    "YL5MS3Z639.keyboard-app.proto.zk.money",
    "YL5MS3Z639.keyboard-app.proto.zk.money.keyboard",
    "YL5MS3Z639.money.zk.mobile-proto",
    "YL5MS3Z639.money.zk.mobile",
    "YL5MS3Z639.money.zk.mobile.staging",
  ] : []
  # The mobile app build that opens the tier's short links: the store build on prod, the staging
  # build on staging.
  ios_link_apps = [var.environment == "prod" ? "YL5MS3Z639.money.zk.mobile" : "YL5MS3Z639.money.zk.mobile.staging"]
  # The staging build on Android, with the team's staging key that signs it. The store build joins
  # on prod once Google Play's app signing key is known. The keyboard prototype's Android app is
  # here for its passkeys: Google Play services refused them with get_login_creds alone (see
  # iac/docs/web-wallet-hosting.md). It declares no link intent filters, so it opens no links.
  android_link_apps = var.environment == "staging" ? [
    {
      package_name             = "money.zk.mobile.staging"
      sha256_cert_fingerprints = ["FA:AA:FD:87:90:EF:7C:B4:E5:9A:15:6C:41:DD:78:EE:54:6A:F2:7A:0E:28:E6:10:17:AE:F0:F2:B2:92:CA:D6"]
    },
    {
      package_name             = "money.zk.proto"
      sha256_cert_fingerprints = ["E5:45:34:DE:63:D9:44:B8:1E:96:A6:CD:9E:9F:94:1C:14:C6:65:3B:01:0A:E1:A8:07:AA:85:88:83:BC:74:EF"]
    },
  ] : []
}
