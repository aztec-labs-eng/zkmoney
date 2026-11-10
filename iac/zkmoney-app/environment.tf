variable "environment" {
  description = "Which tier this run shapes: dev, staging, or prod. No default — every invocation says which."
  type        = string

  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "environment must be \"dev\", \"staging\", or \"prod\"."
  }
}

variable "service_domain" {
  description = "DNS zone and suffix the tier's hosts live under: targets/<tier>.json `domain`."
  type        = string
}

variable "enable_zkmoney_api" {
  description = "Whether the tier runs zkmoney-api: targets/<tier>.json `zkmoneyApi`."
  type        = bool
}

# The interlock: `-var environment=<x>` against the other tier's credentials or backend must die
# before anything is planned. A postcondition (not a `check` block) so the failure is an error.
data "aws_caller_identity" "current" {
  lifecycle {
    postcondition {
      condition     = self.account_id == (var.environment == "prod" ? "478111025638" : var.environment == "dev" ? "537528034684" : "482881544723")
      error_message = "Credentials are for account ${self.account_id}, which is not the ${var.environment} account. Wrong -var environment for these credentials (or vice versa)."
    }
  }
}

data "aws_sns_topic" "prod_alerts" {
  count = var.environment == "prod" ? 1 : 0
  name  = "obsidion-prod-alerts-${var.aws_region}"
}

data "aws_sns_topic" "prod_us_east_1_alerts" {
  count    = var.environment == "prod" ? 1 : 0
  provider = aws.us_east_1
  name     = "obsidion-prod-alerts-us-east-1"
}

# The cloud-console ECS task role that both tiers' reader roles trust (README.md, "cloud-console reader").
# While null, the checked-in reader settings on the module call create no reader.
locals {
  cloud_console_task_role_arn = null
}

# A thin instantiation of modules/app-tier — one call, per-tier values inline as
# environment ternaries. Operator knobs stay variables (variables.tf).

module "app_tier" {
  source = "../modules/app-tier"
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }

  env        = var.environment
  aws_region = var.aws_region
  azs        = ["${var.aws_region}a", "${var.aws_region}b"]
  # Prod is the apex; dev and staging use delegated subzones.
  service_domain_zone   = var.service_domain
  service_domain_suffix = var.service_domain
  publish_dns           = var.publish_dns

  # Prod: HA NAT (one per AZ, ~$32/mo more than single) + synchronous RDS standby; staging is
  # cost-optimized.
  single_nat_gateway = var.environment == "prod" ? false : true
  db_multi_az        = var.environment == "prod" ? true : false
  # Prod applies are run by an operator, so an instance change lands then, not in a later window.
  db_apply_immediately = var.environment == "prod"
  db_instance_class    = var.environment == "prod" ? "db.m7g.large" : "db.t4g.micro"
  # Prod pins on-demand; null = core-backend default (spot allowed).
  ecs_enable_fargate_spot = var.environment == "prod" ? false : null
  # 180 for prod's long account-service onboarding/proving, keep >= CloudFront
  # origin_read_timeout; null = core-backend default (60).
  alb_idle_timeout_seconds = var.environment == "prod" ? 180 : null
  # Each tier owns a mutable buildx cache repository — images stay content-addressed by source
  # sha, so the cache trades nothing for the ~40min a cold prod build costs per deploy.
  create_buildcache_repo = true

  # Staging trusts the CloudFront prefix list alone; prod additionally locks the ALB to its own
  # distributions.
  origin_verify_enabled = var.environment != "staging"
  # The live tiers carry different strings; WAFv2 updates in place on description change.
  waf_description                 = "CloudFront WAF - covers ${var.environment} account-service and zkmoney-api"
  backend_waf_count_mode          = var.backend_waf_count_mode
  backend_waf_log_retention_days  = var.environment == "prod" ? 30 : 7
  backend_waf_rate_limit_per_5min = var.backend_waf_rate_limit_per_5min
  # The fixed tier egress is allowed by identity before geo evaluation, so prod can enforce the
  # viewer policy without blocking the wallet's /svc proxy (#1632).
  backend_geo_enforce = var.environment == "prod"

  # Manifest-managed secret values are never in Terraform: they live only in SSM (surface:
  # iac/secrets/manifest.json, writer: iac/scripts/seed-secrets.sh), so no value enters TF state.
  # The secrets modules compute IAM path/ARN patterns only.

  l2_network = var.environment == "prod" ? "mainnet" : "testnet"
  # Sepolia on testnet tiers. Unset, config.ts defaults to 31337 (which would also bypass auth).
  account_service_chain_id     = var.environment == "prod" ? "1" : "11155111"
  address_registry_bucket_name = var.environment == "staging" ? "obsidion-address-registry-staging" : "obsidion-${var.environment}-address-registry"

  enable_zkmoney_api = var.enable_zkmoney_api
  # The profile store is the boot source for profile-backed workloads.
  enable_config_service = true
  # Flip per tier when the wallet host stands up (staging rehearsal first) — see
  # iac/docs/web-wallet-hosting.md.
  enable_web_wallet = true
  # This checked-in per-tier switch is the launch control. Changing one entry to false does not
  # itself open the site while its KVS key remains; the launch operator removes that key only after
  # the updated function is live. An accidental deletion while true therefore fails closed.
  web_wallet_basic_auth_required = {
    dev     = false
    staging = false
    prod    = false
  }[var.environment]
  # Preview hosts serve unreviewed PR bundles — never on prod; prod-BACKED previews are hosted on staging.
  enable_web_wallet_previews         = var.environment == "staging"
  enable_tag_redirect_distribution   = var.environment == "prod"
  web_wallet_prod_preview_zone       = var.environment == "staging" ? "preview.zk.money" : null
  web_wallet_prod_preview_ios_apps   = var.environment == "staging" ? ["YL5MS3Z639.keyboard-app.proto.zk.money"] : []
  web_wallet_waf_count_mode          = var.web_wallet_waf_count_mode
  web_wallet_waf_rate_limit_per_5min = var.web_wallet_waf_rate_limit_per_5min
  web_wallet_geo_enforce             = var.environment == "prod"
  # The mobile app build that opens the tier's wallet links as universal links.
  web_wallet_ios_link_apps = var.environment == "prod" ? ["YL5MS3Z639.money.zk.mobile"] : var.environment == "staging" ? ["YL5MS3Z639.money.zk.mobile.staging"] : []
  # The staging build on Android, with the team's staging key that signs it. The store build joins
  # on prod once Google Play's app signing key is known.
  web_wallet_android_link_apps = var.environment == "staging" ? [
    { package_name = "money.zk.mobile.staging", sha256_cert_fingerprints = ["FA:AA:FD:87:90:EF:7C:B4:E5:9A:15:6C:41:DD:78:EE:54:6A:F2:7A:0E:28:E6:10:17:AE:F0:F2:B2:92:CA:D6"] },
  ] : []

  # Each tier feeds account-service from its profile document: the image boots from
  # CONFIG_PROFILE_URL and has no other address source.
  enable_account_service_profile = true

  account_service_image_tag            = var.account_service_image_tag
  account_service_track_deployed_image = var.account_service_track_deployed_image
  # Prod is sized for launch load: at 200% rollout overlap six account-service tasks can use 180
  # connections and eight zkmoney-api tasks 160. Dev and staging run one task of each.
  account_service_cpu = var.environment == "prod" ? 1024 : 512
  account_service_autoscale = (
    var.environment == "prod" ? { min = 2, max = 6, target_cpu = 50 } : { min = 1, max = 1, target_cpu = 60 }
  )
  # "domain" is the whole claim server; config.ts refuses any other sub-service name.
  account_service_enabled_services = coalesce(var.account_service_enabled_services, "domain")
  # Full auth bypass on the registration signer (any tag, no bootstrap-key credential, no rate
  # limits) — sandbox/CI only, never a deployed tier: a test-mode wallet presents the placeholder
  # keyId "test", which breaks the campaign<->wallet same-keyId hand-off. The module refuses it on
  # prod outright.
  account_service_test_mode = false
  # 120 for prod's long onboarding/proving requests (= this account's current "Response timeout
  # per origin" quota; AWS max 180 by increase); null = cloudfront-origin default (30).
  account_service_origin_read_timeout = var.environment == "prod" ? 120 : null
  # Staging and prod hold the domainOwner in KMS (AWS-managed). Dev signs with a raw key: the dev
  # Registry's existing domainOwner. Cutting a tier over from raw is a ceremony, not just this apply
  # — see the staging runbook's "domainOwner KMS cutover".
  domain_owner_key_mode = var.environment == "dev" ? "raw" : "kms"

  zkmoney_api_image_tag = var.zkmoney_api_image_tag
  zkmoney_api_cpu       = var.environment == "prod" ? 512 : 256
  zkmoney_api_memory    = var.environment == "prod" ? 1024 : 512
  zkmoney_api_autoscale = (
    var.environment == "prod" ? { min = 2, max = 8, target_cpu = 50 } : { min = 1, max = 1, target_cpu = 60 }
  )
  # The tiers have registered task definitions; CI roll jobs own the image.
  zkmoney_api_track_deployed_image = coalesce(var.zkmoney_api_track_deployed_image, true)

  # Off on every tier until a relay vendor forwards to it (iac/docs/services.md#ohttp-gateway).
  enable_ohttp_gateway               = false
  ohttp_gateway_image_tag            = var.ohttp_gateway_image_tag
  ohttp_gateway_track_deployed_image = coalesce(var.ohttp_gateway_track_deployed_image, false)
  ohttp_gateway_autoscale = (
    var.environment == "prod" ? { min = 2, max = 6, target_cpu = 50 } : { min = 1, max = 1, target_cpu = 60 }
  )

  web_wallet_proxy_lambda_zip_path = var.web_wallet_proxy_lambda_zip_path

  observability_enabled                     = true
  observability_actions_enabled             = var.environment == "prod"
  observability_notification_topic_arn      = one(data.aws_sns_topic.prod_alerts[*].arn)
  edge_observability_notification_topic_arn = one(data.aws_sns_topic.prod_us_east_1_alerts[*].arn)

  config_service_bucket_name = var.config_service_bucket_name
  # The generation selects profiles/<generation>/current.json and matches the tier's
  # MANIFEST_AZTEC_VERSION. Pin the expected identity separately so a wrong URL fails at boot.
  config_profile_generation  = "v6"
  config_expected_profile_id = "${var.environment}-v6"

  # Checked-in reader settings (README.md, "cloud-console reader"). The identifiers are proposed, not read from a
  # deployed reader. A tier set to null gets no reader from them.
  cloud_console_reader = (
    !var.cloud_console_reader_enabled ? null :
    var.cloud_console_reader != null ? var.cloud_console_reader :
    local.cloud_console_task_role_arn == null ? null :
    {
      dev = null
      staging = {
        console_task_role_arn     = local.cloud_console_task_role_arn
        parameter_name            = "/cloud-console-reader/staging/zkmoney-api"
        console_environment_id    = "staging"
        console_environment_label = "Staging"
      }
      prod = {
        console_task_role_arn     = local.cloud_console_task_role_arn
        parameter_name            = "/cloud-console-reader/production/zkmoney-api"
        console_environment_id    = "production"
        console_environment_label = "Production"
      }
    }[var.environment]
  )
}
