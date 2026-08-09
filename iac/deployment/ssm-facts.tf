# The facts bus: non-secret app-infra outputs published as SSM parameters under
# /obsidion/<env>/facts/ so any consumer with modest IAM — shell, TS, a workstation, a
# runner — resolves them there instead of being fed env vars by a workflow. Deliberately
# disjoint from /obsidion/<env>/<service>/ (service-secret SecureStrings): an IAM grant
# on the facts subtree must never include a secret path.

locals {
  ssm_facts = {
    "address-registry/bucket"          = module.backend_tier.address_registry_bucket
    "address-registry/distribution-id" = module.backend_tier.address_registry_distribution_id
    "address-registry/url"             = module.backend_tier.address_registry_url
    # Stable service DNS, not the CloudFront domain. Suffix == zone in both tiers;
    # mirrors the service_domain_suffix ternary in environment.tf.
    "services/account-service/url" = "https://account.${var.environment == "prod" ? "zk.money" : "staging.zk.money"}"

    # Roll-tooling identity. backend/<service>/{tag,digest} under the same subtree is the
    # deployment record — written by .github/scripts/backend-roll.sh after each service
    # stabilizes, never by Terraform.
    "backend/ecr-url" = module.backend_tier.ecr_url
    "backend/cluster" = module.backend_tier.ecs_cluster_name
  }

  # Published only once the tier's config-service exists — gated on the same local the
  # module call reads, so the parameters appear in the enabling apply. Gated services
  # (paylink, zkmoney-api) join ssm_facts when something consumes their URLs.
  ssm_facts_config_service = {
    "config-service/bucket"            = module.backend_tier.config_service_bucket
    "config-service/distribution-id"   = module.backend_tier.config_service_distribution_id
    "config-service/profiles-base-url" = module.backend_tier.config_service_profiles_base_url
  }
}

resource "aws_ssm_parameter" "fact" {
  for_each = merge(local.ssm_facts, local.enable_config_service ? local.ssm_facts_config_service : {})

  name  = "/obsidion/${var.environment}/facts/${each.key}"
  type  = "String"
  value = each.value
}
