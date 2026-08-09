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
  }

}

resource "aws_ssm_parameter" "fact" {
  for_each = local.ssm_facts

  name  = "/obsidion/${var.environment}/facts/${each.key}"
  type  = "String"
  value = each.value
}
