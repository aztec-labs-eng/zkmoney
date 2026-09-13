# The facts bus: non-secret app-infra outputs published as SSM parameters under
# /obsidion/<env>/facts/ so any consumer with modest IAM — shell, TS, a workstation, a
# runner — resolves them there instead of being fed env vars by a workflow. Deliberately
# disjoint from /obsidion/<env>/<service>/ (service-secret SecureStrings): an IAM grant
# on the facts subtree must never include a secret path.

locals {
  ssm_facts = {
    "deploy/state-bucket"                = module.backend_tier.deploy_state_bucket
    "backend/ecr-url"                    = module.backend_tier.ecr_url
    "backend/cluster"                    = module.backend_tier.ecs_cluster_name
    "backend/services"                   = join(",", module.backend_tier.backend_services)
    "backend/buildcache-url"             = coalesce(module.backend_tier.buildcache_url, "NONE")
    "config-service/bucket"              = coalesce(module.backend_tier.config_service_bucket, "NONE")
    "config-service/distribution-id"     = coalesce(module.backend_tier.config_service_distribution_id, "NONE")
    "web-wallet/bucket"                  = coalesce(module.backend_tier.web_wallet_bucket, "NONE")
    "web-wallet/distribution-id"         = coalesce(module.backend_tier.web_wallet_distribution_id, "NONE")
    "web-wallet/preview-distribution-id" = coalesce(module.backend_tier.web_wallet_preview_distribution_id, "NONE")
    "web-wallet/proxy-function"          = coalesce(module.backend_tier.web_wallet_proxy_function, "NONE")
    "web-wallet/rum-app-monitor-id"      = coalesce(try(module.backend_tier.web_wallet_rum_client_config.app_monitor_id, null), "NONE")
    "web-wallet/rum-identity-pool-id"    = coalesce(try(module.backend_tier.web_wallet_rum_client_config.identity_pool_id, null), "NONE")
    "web-wallet/rum-region"              = coalesce(try(module.backend_tier.web_wallet_rum_client_config.region, null), "NONE")
    "web-wallet/rum-session-sample-rate" = coalesce(try(tostring(module.backend_tier.web_wallet_rum_client_config.session_sample_rate), null), "NONE")
    "web-wallet/rum-source-map-bucket"   = coalesce(module.backend_tier.web_wallet_rum_source_map_bucket, "NONE")
    "services/account-service/url"       = module.backend_tier.account_service_url
    "services/zkmoney-api/url"           = module.backend_tier.zkmoney_api_url
    # NONE on raw-key tiers. contracts-deploy.sh exports it as CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN
    # so the ClaimFPC pubkey comes from the live signing key (GetPublicKey) instead of a seeded pin.
    "services/account-service/domain-owner-key-arn" = coalesce(module.backend_tier.domain_owner_key_arn, "NONE")
  }
}

resource "aws_ssm_parameter" "fact" {
  for_each = local.ssm_facts

  name  = "/obsidion/${var.environment}/facts/${each.key}"
  type  = "String"
  value = each.value
}
