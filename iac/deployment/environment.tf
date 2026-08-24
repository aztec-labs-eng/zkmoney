variable "environment" {
  description = "Which tier this run shapes: staging or prod. No default — every invocation says which."
  type        = string

  validation {
    condition     = contains(["staging", "prod"], var.environment)
    error_message = "environment must be \"staging\" or \"prod\"."
  }
}

# The interlock: `-var environment=<x>` against the other tier's credentials or backend must die
# before anything is planned. A postcondition (not a `check` block) so the failure is an error.
data "aws_caller_identity" "current" {
  lifecycle {
    postcondition {
      condition     = self.account_id == (var.environment == "prod" ? "478111025638" : "482881544723")
      error_message = "Credentials are for account ${self.account_id}, which is not the ${var.environment} account. Wrong -var environment for these credentials (or vice versa)."
    }
  }
}

# A thin instantiation of modules/backend-tier — one call, per-tier values inline as
# environment ternaries. Operator knobs stay variables (variables.tf).

module "backend_tier" {
  source = "../modules/backend-tier"
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }

  env        = var.environment
  aws_region = var.aws_region
  azs        = ["${var.aws_region}a", "${var.aws_region}b"]
  # Suffix == zone in both tiers; prod is the apex, staging a delegated subzone.
  service_domain_zone   = var.environment == "prod" ? "zk.money" : "staging.zk.money"
  service_domain_suffix = var.environment == "prod" ? "zk.money" : "staging.zk.money"
  publish_dns           = var.publish_dns

  # Prod: HA NAT (one per AZ, ~$32/mo more than single) + synchronous RDS standby; staging is
  # cost-optimized.
  single_nat_gateway = var.environment == "prod" ? false : true
  db_multi_az        = var.environment == "prod" ? true : false
  db_instance_class  = var.environment == "prod" ? "db.t4g.small" : "db.t4g.micro"
  # Prod pins on-demand; null = core-backend default (spot allowed).
  ecs_enable_fargate_spot = var.environment == "prod" ? false : null
  # 180 for prod's long account-service onboarding/proving, keep >= CloudFront
  # origin_read_timeout; null = core-backend default (60).
  alb_idle_timeout_seconds = var.environment == "prod" ? 180 : null
  # Both tiers own a mutable buildx cache repository — images stay content-addressed by source
  # sha, so the cache trades nothing for the ~40min a cold prod build costs per deploy.
  create_buildcache_repo = true

  # Staging trusts the CloudFront prefix list alone; prod additionally locks the ALB to its own
  # distributions.
  origin_verify_enabled = var.environment == "prod" ? true : false
  # The live tiers carry different strings; WAFv2 updates in place on description change.
  waf_description = var.environment == "prod" ? "CloudFront WAF - covers every public prod service" : "CloudFront WAF - covers every public service: account-service, zkmoney-api"

  # Secret values are NEVER managed by Terraform: GitHub Environments hold them
  # (iac/secrets/manifest.json is the surface) and sync-secrets.sh writes SSM, so no value
  # enters TF state. The secrets modules compute IAM path/ARN patterns only.

  l2_network = var.environment == "prod" ? "mainnet" : "testnet"
  # Sepolia on staging. Unset, config.ts defaults to 31337 (which would also bypass auth).
  account_service_chain_id     = var.environment == "prod" ? "1" : "11155111"
  address_registry_bucket_name = var.environment == "prod" ? "obsidion-prod-address-registry" : "obsidion-address-registry-staging"

  # zkmoney-api and paylink run the same in both tiers. The profile-dependent services do not:
  # jwk-cron boots from a profile document and account-service profile mode reads one, so both stay
  # off on prod until a mainnet profile is authored and a config-service store serves it — which is
  # also why config-service itself is staging-only for now.
  enable_oidc_jwk_cron = var.environment == "prod" ? false : true
  enable_zkmoney_api   = true
  # The store stands up on every tier, including prod: creating the bucket and its distribution is
  # what a first publish needs, and nothing reads prod's until the consumer gate below flips.
  enable_config_service = true
  # Flip per tier when the wallet host stands up (staging rehearsal first) — see
  # docs/deploy-runbook.md Part 3.
  enable_web_wallet = true
  # Preview hosts serve unreviewed PR bundles — never on prod.
  enable_web_wallet_previews = var.environment != "prod"

  # Turning this on is what moves the three hand-seeded OXIDE_ACCOUNT_* addresses onto the document.
  enable_account_service_profile = var.environment == "prod" ? false : true

  oidc_jwk_cron_image_tag = var.oidc_jwk_cron_image_tag
  # This family is new wherever the moved blocks did not adopt one. Pin the bootstrap image in both
  # tiers until the first CI roll registers a revision; an operator can then opt into tracking.
  oidc_jwk_cron_track_deployed_image = coalesce(var.oidc_jwk_cron_track_deployed_image, false)

  account_service_image_tag            = var.account_service_image_tag
  account_service_track_deployed_image = var.account_service_track_deployed_image
  # Full gasless stack + browser onboarding (xauth) on both tiers. Seed the tier's two X-OAuth
  # secrets before its account-service roll — the pre-roll validate gate blocks without them.
  account_service_enabled_services = coalesce(
    var.account_service_enabled_services,
    "domain,paymaster,bundler,xauth"
  )
  # The Registry name domain — fixed per network, like the chain id. oxide's prod.json leaves
  # ensDomain empty by design; the wallet hardcodes zk.money on mainnet the same way.
  account_service_ens_domain = var.environment == "prod" ? "zk.money" : "oxidestaging.eth"
  # Staging drops the X account-age floor to a day so a test handle is usable almost immediately;
  # prod keeps the 365-day price on the Sybil anchor. Non-zero on purpose — 0 would also skip the
  # fail-closed refusal of an unreadable created_at, and staging is where that branch gets exercised.
  account_service_x_min_account_age_days = var.environment == "prod" ? "365" : "1"
  account_service_x_redirect_uri = coalesce(
    var.account_service_x_redirect_uri,
    var.environment == "prod"
    ? "https://wallet.zk.money/auth/x/callback"
    : "https://wallet.staging.zk.money/auth/x/callback"
  )
  # Sandbox-parity onboarding escape hatch (any tag, no X / App Attest, no rate limits). Pinned
  # off on prod regardless of the tfvar — it is a full auth bypass on a funded paymaster.
  account_service_test_mode = var.environment == "prod" ? false : var.account_service_test_mode
  # 120 for prod's long onboarding/proving requests (= this account's current "Response timeout
  # per origin" quota; AWS max 180 by increase); null = cloudfront-origin default (30).
  account_service_origin_read_timeout = var.environment == "prod" ? 120 : null
  # Both tiers hold the domainOwner in KMS (AWS-managed). Cutting a tier over from raw is a
  # ceremony, not just this apply — see the staging runbook's "domainOwner KMS cutover".
  domain_owner_key_mode = "kms"

  zkmoney_api_image_tag = var.zkmoney_api_image_tag
  # prod: brand-new family — the track data source errors before the first backend roll registers
  # it, and the pinned bootstrap tag is never pushed, so the service sits failed until that roll.
  zkmoney_api_track_deployed_image = coalesce(var.zkmoney_api_track_deployed_image, var.environment == "prod" ? false : true)

  web_wallet_proxy_lambda_zip_path = var.web_wallet_proxy_lambda_zip_path

  config_service_bucket_name = var.config_service_bucket_name
  # Which document to fetch is an operator knob; which identity the tier accepts is a property of
  # the tier, alongside l2_network above. Keeping them apart is what makes the boot-time comparison
  # able to catch a tier pointed at the wrong profile. The id names the tier and its rollup
  # generation, so a rollup migration bumps it here — which is the deliberate redeploy.
  config_expected_profile_id = var.environment == "prod" ? "mainnet-v5" : "staging-v5"
}

# One-shot forgetting of the retired REPLACE shells (staging; prod never created any). The
# parameters stay live in SSM — sync-secrets.sh owns them now — they only leave Terraform state.
# Delete this block once the forgetting apply has run on staging.
removed {
  from = module.backend_tier.module.secrets.aws_ssm_parameter.this

  lifecycle {
    destroy = false
  }
}
