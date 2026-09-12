variable "environment" {
  description = "Which tier this run shapes: dev, staging or prod. No default — every invocation says which."
  type        = string

  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "environment must be \"dev\", \"staging\" or \"prod\"."
  }
}

# The interlock: `-var environment=<x>` against another tier's credentials or backend must die
# before anything is planned. A postcondition (not a `check` block) so the failure is an error.
data "aws_caller_identity" "current" {
  lifecycle {
    postcondition {
      condition = self.account_id == (
        var.environment == "prod" ? "478111025638" :
        var.environment == "dev" ? "537528034684" : "482881544723"
      )
      error_message = "Credentials are for account ${self.account_id}, which is not the ${var.environment} account. Wrong -var environment for these credentials (or vice versa)."
    }
  }
}

# A thin instantiation of modules/backend-tier — one call, per-tier values inline as
# environment ternaries. Operator knobs stay variables (variables.tf).
#
# dev and staging are the same shape; they differ only in zone, account and the ids derived from
# the tier name, so the non-prod branch of each ternary interpolates var.environment rather than
# naming staging.

module "backend_tier" {
  source = "../modules/backend-tier"
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }

  env        = var.environment
  aws_region = var.aws_region
  azs        = ["${var.aws_region}a", "${var.aws_region}b"]
  # Suffix == zone in every tier; prod is the apex, dev and staging delegated subzones.
  service_domain_zone   = var.environment == "prod" ? "zk.money" : "${var.environment}.zk.money"
  service_domain_suffix = var.environment == "prod" ? "zk.money" : "${var.environment}.zk.money"
  publish_dns           = var.publish_dns

  # Prod: HA NAT (one per AZ, ~$32/mo more than single) + synchronous RDS standby; the non-prod
  # tiers are cost-optimized.
  single_nat_gateway = var.environment == "prod" ? false : true
  db_multi_az        = var.environment == "prod" ? true : false
  db_instance_class  = var.environment == "prod" ? "db.t4g.small" : "db.t4g.micro"
  # Prod pins on-demand; null = core-backend default (spot allowed).
  ecs_enable_fargate_spot = var.environment == "prod" ? false : null
  # 180 for prod's long account-service onboarding/proving, keep >= CloudFront
  # origin_read_timeout; null = core-backend default (60).
  alb_idle_timeout_seconds = var.environment == "prod" ? 180 : null
  # Every tier owns a mutable buildx cache repository — images stay content-addressed by source
  # sha, so the cache trades nothing for the ~40min a cold prod build costs per deploy.
  create_buildcache_repo = true

  # Dev exercises the production origin boundary from its first bring-up. Staging retains its
  # current prefix-list-only behavior until a separate rollout proves that live change there.
  origin_verify_enabled = var.environment != "staging"
  # The live tiers carry different strings; WAFv2 updates in place on description change.
  waf_description                 = "CloudFront WAF - covers ${var.environment} account-service and zkmoney-api"
  backend_waf_count_mode          = var.backend_waf_count_mode
  backend_waf_log_retention_days  = var.environment == "prod" ? 30 : 7
  backend_waf_rate_limit_per_5min = var.backend_waf_rate_limit_per_5min
  # Temporarily off on prod: the shared ACL sees the /svc proxy's egress, not the viewer's, so
  # enforcing geo here 403s every proxied request. Revert when #1632 lands.
  backend_geo_enforce = false

  # Manifest-managed secret values are never in Terraform: they live only in SSM (surface:
  # iac/secrets/manifest.json, writer: iac/scripts/seed-secrets.sh), so no value enters TF state.
  # The secrets modules compute IAM path/ARN patterns only.

  l2_network = var.environment == "prod" ? "mainnet" : "testnet"
  # Sepolia off mainnet. Unset, config.ts defaults to 31337 (which would also bypass auth).
  account_service_chain_id = var.environment == "prod" ? "1" : "11155111"
  # Prod's bucket predates the <purpose>-<tier> convention the other tiers follow.
  address_registry_bucket_name = var.environment == "prod" ? "obsidion-prod-address-registry" : "obsidion-address-registry-${var.environment}"

  # zkmoney-api and paylink run the same in every tier. The profile-dependent services do not:
  # jwk-cron boots from a profile document and account-service profile mode reads one, so both stay
  # off on prod until a mainnet profile is authored and a config-service store serves it — which is
  # also why config-service itself is non-prod-only for now.
  enable_oidc_jwk_cron = var.environment == "prod" ? false : true
  enable_zkmoney_api   = true
  # The store stands up on every tier, including prod: creating the bucket and its distribution is
  # what a first publish needs, and nothing reads prod's until the consumer gate below flips.
  enable_config_service = true
  # Flip per tier when the wallet host stands up (staging rehearsal first) — see
  # docs/deploy-runbook.md Part 3.
  enable_web_wallet = true
  # This checked-in per-tier switch is the launch control. Changing one entry to false does not
  # itself open the site while its KVS key remains; the launch operator removes that key only after
  # the updated function is live. An accidental deletion while true therefore fails closed.
  web_wallet_basic_auth_required = {
    dev     = true
    staging = true
    prod    = true
  }[var.environment]
  # Preview migration is a later change with its own RP-ID boundary. Preserve the live staging
  # distribution for now; a greenfield dev bring-up creates only the canonical wallet.
  enable_web_wallet_previews         = var.environment == "staging"
  web_wallet_waf_count_mode          = var.web_wallet_waf_count_mode
  web_wallet_waf_rate_limit_per_5min = var.web_wallet_waf_rate_limit_per_5min
  web_wallet_geo_enforce             = var.environment == "prod"

  # Every tier feeds account-service from the profile document: the image boots from
  # CONFIG_PROFILE_URL and has no other address source.
  enable_account_service_profile = true

  oidc_jwk_cron_image_tag            = var.oidc_jwk_cron_image_tag
  oidc_jwk_cron_track_deployed_image = var.oidc_jwk_cron_track_deployed_image

  account_service_image_tag            = var.account_service_image_tag
  account_service_track_deployed_image = var.account_service_track_deployed_image
  # "domain" is the whole claim server; config.ts refuses any other sub-service name.
  account_service_enabled_services = coalesce(var.account_service_enabled_services, "domain")
  # Full auth bypass on the registration signer (any tag, no bootstrap-key credential, no rate
  # limits) — sandbox/CI only, never a deployed tier: a test-mode wallet presents the placeholder
  # keyId "test", which breaks the campaign<->wallet same-keyId hand-off. The module refuses it on
  # prod outright. dev is internet-reachable too, so it stays false there as well.
  account_service_test_mode = false
  # 120 for prod's long onboarding/proving requests (= this account's current "Response timeout
  # per origin" quota; AWS max 180 by increase); null = cloudfront-origin default (30).
  account_service_origin_read_timeout = var.environment == "prod" ? 120 : null
  # Every tier holds the domainOwner in KMS (AWS-managed). Cutting a tier over from raw is a
  # ceremony, not just this apply — see the staging runbook's "domainOwner KMS cutover".
  domain_owner_key_mode = "kms"

  zkmoney_api_image_tag = var.zkmoney_api_image_tag
  # Every tier has registered task definitions; CI roll jobs own the image.
  zkmoney_api_track_deployed_image = coalesce(var.zkmoney_api_track_deployed_image, true)

  web_wallet_proxy_lambda_zip_path = var.web_wallet_proxy_lambda_zip_path
  # The launch campaign that may frame the wallet's /bridge.html to hand a key over. dev and
  # staging each have their own campaign alias; prod stays null until the campaign has a prod one.
  # Must equal the origin of the WEB_WALLET_CAMPAIGN_URL the wallet build bakes for the tier
  # (docs/deploy-runbook.md §3.4 checks).
  web_wallet_campaign_origin = var.environment == "prod" ? null : "https://launch.${var.environment}.zk.money"

  config_service_bucket_name = var.config_service_bucket_name
  # Which document to fetch is an operator knob; which identity the tier accepts is a property of
  # the tier, alongside l2_network above. Keeping them apart is what makes the boot-time comparison
  # able to catch a tier pointed at the wrong profile. The id names the tier and its rollup
  # generation, so a rollup migration bumps it here — which is the deliberate redeploy.
  # The deploy publishes <target>-<MANIFEST_AZTEC_VERSION>.json, so both ids follow the target name.
  config_profile_id          = "${var.environment}-v5"
  config_expected_profile_id = "${var.environment}-v5"
}

# One-shot forgetting of the retired REPLACE shells (staging; prod and dev never created any). The
# parameters stay live in SSM, owned by iac/scripts/seed-secrets.sh — they only leave Terraform state.
# Delete this block once the forgetting apply has run on staging.
removed {
  from = module.backend_tier.module.secrets.aws_ssm_parameter.this

  lifecycle {
    destroy = false
  }
}
