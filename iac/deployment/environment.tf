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

locals {
  # Locals (not inline) because the published facts below gate on the same values — a fact and the
  # service it describes cannot drift. Flipping config-service on happens here, in lockstep with
  # that tier's accounts/<tier> publish policy.
  # Staging on (2026-08-13): reconcile publishes into this store. Prod stays off until
  # profiles/mainnet.json exists — an environment with no profile cannot reconcile.
  enable_config_service = var.environment == "prod" ? false : true
  enable_zkmoney_api    = var.environment == "prod" ? false : true
}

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
  # No build cache on prod — its images are from-scratch, deterministic.
  create_buildcache_repo = var.environment == "prod" ? false : true

  # Staging trusts the CloudFront prefix list alone; prod additionally locks the ALB to its own
  # distributions.
  origin_verify_enabled = var.environment == "prod" ? true : false
  # The live tiers carry different strings and WAFv2 updates on description change — verbatim.
  waf_description = var.environment == "prod" ? "CloudFront WAF - covers every public prod service" : "CloudFront WAF - covers every public service: paylink, account-service, zkmoney-api"

  # Prod secret values are NEVER managed by Terraform: the seeder and rds-bootstrap.sh create
  # every parameter out-of-band, so no value enters TF state (the declared bundles only compute
  # ARN patterns for task-role IAM). Staging gets REPLACE shells, seeding gated by
  # validate-staging-secrets.sh, and declares the deploy.ts bundle (contracts deploy from CI).
  create_secret_parameters = var.environment == "prod" ? false : true
  declare_deploy_secrets   = var.environment == "prod" ? false : true

  l2_network = var.environment == "prod" ? "mainnet" : "testnet"
  # Sepolia on staging. Unset, config.ts defaults to 31337 (which would also bypass auth).
  account_service_chain_id     = var.environment == "prod" ? "1" : "11155111"
  address_registry_bucket_name = var.environment == "prod" ? "obsidion-prod-address-registry" : "obsidion-address-registry-staging"

  # jwk-cron deferred from the initial prod launch — re-enable per iac/docs/prod-deploy-runbook.md.
  # zkmoney-api / paylink not mirrored to prod yet; config-service off on both (staging flipped
  # to false on next).
  enable_oidc_jwk_cron  = var.environment == "prod" ? false : true
  enable_zkmoney_api    = local.enable_zkmoney_api
  enable_paylink        = var.environment == "prod" ? false : true
  enable_config_service = local.enable_config_service

  oidc_jwk_cron_image_tag = var.oidc_jwk_cron_image_tag
  # Prod tracks; staging pins until the first CI roll registers the renamed (ex-email-registry)
  # family — flip staging's branch to true after that roll.
  oidc_jwk_cron_track_deployed_image = coalesce(
    var.oidc_jwk_cron_track_deployed_image, var.environment == "prod" ? true : false
  )

  account_service_image_tag            = var.account_service_image_tag
  account_service_track_deployed_image = var.account_service_track_deployed_image
  # xauth on staging only — already live there (its two X-OAuth secret shells are seeded).
  account_service_enabled_services = coalesce(
    var.account_service_enabled_services,
    var.environment == "prod" ? "domain,paymaster,bundler" : "domain,paymaster,bundler,xauth"
  )
  # The staging Registry serves *.oxidestaging.eth — fixed per network, like the chain id. null
  # on prod = no browser onboarding: the xauth env trio and the x-obsidion-session edge headers
  # are omitted.
  account_service_ens_domain     = var.environment == "prod" ? null : "oxidestaging.eth"
  account_service_x_redirect_uri = var.account_service_x_redirect_uri
  # 120 for prod's long onboarding/proving requests (= this account's current "Response timeout
  # per origin" quota; AWS max 180 by increase); null = cloudfront-origin default (30).
  account_service_origin_read_timeout = var.environment == "prod" ? 120 : null
  # Prod's domainOwner lives in KMS (BYOK) — no raw keys there; staging reuses the existing raw
  # key already wired into the deployed Registry.
  domain_owner_key_mode = var.environment == "prod" ? "kms" : "raw"

  zkmoney_api_image_tag            = var.zkmoney_api_image_tag
  zkmoney_api_track_deployed_image = var.zkmoney_api_track_deployed_image

  paylink_get_lambda_zip_path   = var.paylink_get_lambda_zip_path
  paylink_store_lambda_zip_path = var.paylink_store_lambda_zip_path

  config_service_bucket_name = var.config_service_bucket_name
}

# One item per source commit. Infra, backend, and contract deploys each update their own subtree,
# so release identity is (env, sourceCommit) and there is no sort key, TTL, stream, or index.
module "deployments" {
  source = "../modules/lib/dynamodb-kv-table"

  name          = "obsidion-${var.environment}-deployments"
  partition_key = "sourceCommit"

  point_in_time_recovery = var.environment == "prod"
  deletion_protection    = var.environment == "prod"
}

# The facts bus. Non-secret outputs published so any consumer with modest IAM — shell, TS, a
# workstation, a runner — resolves them instead of being fed env vars by a workflow. The subtree is
# disjoint from the service SecureStrings at /obsidion/<env>/<service>/: a grant on facts must never
# reach a secret.
#
# `services/` is the only client-safe subtree — those URLs are what a wallet is told. Everything
# else is deploy plumbing, read by name by the one tool that needs it (contracts deploy wants the
# registry bucket, deployctl wants the table), and must never reach a published profile.
resource "aws_ssm_parameter" "fact" {
  for_each = merge(
    {
      "address-registry/bucket"          = module.backend_tier.address_registry_bucket
      "address-registry/distribution-id" = module.backend_tier.address_registry_distribution_id
      "deployments/table-name"           = module.deployments.name
      # What backend deploy needs to find the tier: where images live, what to roll them on, and
      # which services this tier runs. Observed image results go to the commit-scoped release, never
      # back onto this current-state bus.
      "backend/ecr-url"              = module.backend_tier.ecr_url
      "backend/cluster"              = module.backend_tier.ecs_cluster_name
      "backend/services"             = join(",", module.backend_tier.backend_services)
      "services/account-service/url" = module.backend_tier.account_service_url
    },
    # A URL for a service the tier does not run would be a fact that resolves to nothing.
    local.enable_zkmoney_api ? {
      "services/zkmoney-api/url" = module.backend_tier.zkmoney_api_url
    } : {},
    # Presence is the signal: a tier that builds from scratch publishes no buildcache fact.
    module.backend_tier.buildcache_url != null ? {
      "backend/buildcache-url" = module.backend_tier.buildcache_url
    } : {},
    # Published in the same apply that creates the config-service, never before it.
    local.enable_config_service ? {
      "config-service/bucket"            = module.backend_tier.config_service_bucket
      "config-service/distribution-id"   = module.backend_tier.config_service_distribution_id
      "config-service/profiles-base-url" = module.backend_tier.config_service_profiles_base_url
    } : {},
  )

  name  = "/obsidion/${var.environment}/facts/${each.key}"
  type  = "String"
  value = each.value
}
