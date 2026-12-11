locals {
  # The mobile app's staging build: its iOS app ID, and its Android package signed with the team's
  # staging key.
  mobile_staging_ios = "YL5MS3Z639.money.zk.mobile.staging"
  mobile_staging_android = {
    package_name             = "money.zk.mobile.staging"
    sha256_cert_fingerprints = ["FA:AA:FD:87:90:EF:7C:B4:E5:9A:15:6C:41:DD:78:EE:54:6A:F2:7A:0E:28:E6:10:17:AE:F0:F2:B2:92:CA:D6"]
  }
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
  comment = {
    dev     = "dev.zk.money: short links and the app association files"
    staging = "staging.zk.money: short links and the site"
    prod    = "zk.money + www: short links and the site"
  }[var.environment]
  # The tier's *.<zone> certificate (iac/zkmoney-app) publishes the apex's validation record.
  skip_validation_names = [local.domain]
  # Android apps that may use the tier's passkeys (Digital Asset Links on the RP apex). On staging:
  # the Android POC, signed with its debug key, the mobile app's staging build, and the keyboard
  # prototype's Android app, signed with its debug key. On dev: the mobile app's staging build.
  android_apps = var.environment == "staging" ? [
    {
      package_name             = "money.zk.android.poc"
      sha256_cert_fingerprints = ["DB:18:96:84:F2:5A:52:F5:CB:42:C9:E7:9F:01:EB:5D:64:D2:D9:F4:72:66:DC:46:4D:2D:35:B7:7A:EF:C9:51"]
    },
    local.mobile_staging_android,
    {
      package_name             = "money.zk.proto"
      sha256_cert_fingerprints = ["E5:45:34:DE:63:D9:44:B8:1E:96:A6:CD:9E:9F:94:1C:14:C6:65:3B:01:0A:E1:A8:07:AA:85:88:83:BC:74:EF"]
    },
  ] : var.environment == "dev" ? [local.mobile_staging_android] : []
  # iOS apps that may use the tier's passkeys (web credentials on the RP apex). On staging: the
  # keyboard prototype's app and its keyboard extension, the mobile app's prototype build, and the
  # mobile app's store and staging builds. On dev: the mobile app's staging build.
  ios_apps = var.environment == "staging" ? [
    "YL5MS3Z639.keyboard-app.proto.zk.money",
    "YL5MS3Z639.keyboard-app.proto.zk.money.keyboard",
    "YL5MS3Z639.money.zk.mobile-proto",
    "YL5MS3Z639.money.zk.mobile",
    local.mobile_staging_ios,
  ] : var.environment == "dev" ? [local.mobile_staging_ios] : []
  # The mobile app build that opens the tier's short links: the store build on prod, the staging
  # build on dev and staging.
  ios_link_apps = [var.environment == "prod" ? "YL5MS3Z639.money.zk.mobile" : local.mobile_staging_ios]
  # The same build on Android, with the keys that sign it: Google Play's three app signing keys for
  # the store build (the classical key, and the hybrid classical and ML-DSA keys Android 17 and
  # later check; never the upload key), the team's staging key for the staging build. The keyboard
  # prototype's Android app is here on staging for its passkeys: Google Play services refused them
  # with get_login_creds alone (see iac/docs/web-wallet-hosting.md). It declares no link intent
  # filters, so it opens no links.
  android_link_apps = var.environment == "prod" ? [
    {
      package_name = "money.zk.mobile"
      sha256_cert_fingerprints = [
        "1C:B8:1F:17:BA:0D:0E:F2:1A:A3:9C:C4:FD:26:F2:88:6A:CA:0A:DB:86:D0:74:77:79:0D:4C:39:18:77:E4:FA",
        "7F:46:6C:AB:2F:C3:FC:B6:0B:86:49:E2:D6:DC:9E:62:EB:7F:FE:2A:E9:D0:CE:A0:2B:52:57:A6:4D:78:A0:3D",
        "4F:E5:AC:52:ED:29:7A:65:4E:70:7D:70:2A:BE:D5:A4:22:4D:F7:AC:EB:42:DE:45:F7:B2:E3:AF:E7:59:B5:9F",
      ]
    },
    ] : var.environment == "staging" ? [
    local.mobile_staging_android,
    {
      package_name             = "money.zk.proto"
      sha256_cert_fingerprints = ["E5:45:34:DE:63:D9:44:B8:1E:96:A6:CD:9E:9F:94:1C:14:C6:65:3B:01:0A:E1:A8:07:AA:85:88:83:BC:74:EF"]
    },
  ] : [local.mobile_staging_android]
}
