# The facts bus: non-secret app-infra outputs published as SSM parameters under
# /obsidion/<env>/facts/ so any consumer with modest IAM — shell, TS, a workstation, a
# runner — resolves them there instead of being fed env vars by a workflow. Deliberately
# disjoint from /obsidion/<env>/<service>/ (service-secret SecureStrings): an IAM grant
# on the facts subtree must never include a secret path.

locals {
  ssm_facts = {
    "deploy/state-bucket"                     = module.app_tier.deploy_state_bucket
    "backend/ecr-url"                         = module.app_tier.ecr_url
    "backend/cluster"                         = module.app_tier.ecs_cluster_name
    "backend/services"                        = join(",", module.app_tier.backend_services)
    "backend/buildcache-url"                  = coalesce(module.app_tier.buildcache_url, "NONE")
    "config-service/bucket"                   = coalesce(module.app_tier.config_service_bucket, "NONE")
    "config-service/distribution-id"          = coalesce(module.app_tier.config_service_distribution_id, "NONE")
    "web-wallet/bucket"                       = coalesce(module.app_tier.web_wallet_bucket, "NONE")
    "web-wallet/distribution-id"              = coalesce(module.app_tier.web_wallet_distribution_id, "NONE")
    "web-wallet/preview-distribution-id"      = coalesce(module.app_tier.web_wallet_preview_distribution_id, "NONE")
    "web-wallet/prod-preview/bucket"          = coalesce(module.app_tier.web_wallet_prod_preview_bucket, "NONE")
    "web-wallet/prod-preview/distribution-id" = coalesce(module.app_tier.web_wallet_prod_preview_distribution_id, "NONE")
    "web-wallet/prod-preview/host-zone"       = coalesce(module.app_tier.web_wallet_prod_preview_host_zone, "NONE")
    "web-wallet/proxy-function"               = coalesce(module.app_tier.web_wallet_proxy_function, "NONE")
    "observability/alert-topic-arn"           = coalesce(module.app_tier.observability_alert_topic_arn, "NONE")
    "observability/dashboard-name"            = coalesce(module.app_tier.observability_dashboard_name, "NONE")
    "observability/edge-alert-topic-arn"      = coalesce(module.app_tier.edge_alert_topic_arn, "NONE")
    "services/account-service/url"            = module.app_tier.account_service_url
    "services/zkmoney-api/url"                = coalesce(module.app_tier.zkmoney_api_url, "NONE")
    # NONE on raw-key tiers. run_contract_deployer.sh exports it as CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN
    # so the ClaimFPC pubkey comes from the live signing key (GetPublicKey) instead of a seeded pin.
    "services/account-service/domain-owner-key-arn" = coalesce(module.app_tier.domain_owner_key_arn, "NONE")
  }
}

resource "aws_ssm_parameter" "fact" {
  for_each = merge(
    local.ssm_facts,
    local.resolver_enabled ? { "services/resolver-service/url" = local.resolver_public_url } : {},
    local.resolver_serving ? { "services/resolver-service/runtime" = jsonencode(local.resolver_runtime_output) } : {},
  )

  name  = "/obsidion/plyg/deployments/${var.deployment}/facts/${each.key}"
  type  = "String"
  value = each.value
}
