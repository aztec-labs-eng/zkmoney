# The resolver gateway, relayers, L1 observer and OTel collector of this target (services.md). targets/<target>.json
# names the target's Oxide environment and its tier's SSM root, under which the target's facts and settings live; the
# deployer and the workflows read the same file. Every AWS name follows the target; metrics keep the Oxide environment.

locals {
  oxide_environment = local.target.oxidePeriphery.oxideEnvironment
  periphery_names = {
    factsPath = "${local.target.ssmPrefix}/facts/oxide-periphery/${var.environment}"
    ssmPath   = "${local.target.ssmPrefix}/oxide-periphery/${var.environment}"
  }
  # The target's oxidePeriphery.allowUnprofitableRelayer, false when absent. prod runs no relayer.
  relayer_allow_unprofitable = lookup(local.target.oxidePeriphery, "allowUnprofitableRelayer", false)
  # The target's oxidePeriphery.l1ObserverTokenSymbols; without them every token gets the alarms.
  l1_observer_token_symbols = lookup(local.target.oxidePeriphery, "l1ObserverTokenSymbols", [])
  # The target's oxidePeriphery.globalMetricsEnabled; without it the collector stays CloudWatch-only.
  global_otel_endpoint = lookup(local.target.oxidePeriphery, "globalMetricsEnabled", false) ? "https://otel.aztec-labs.com" : null
  # In prod, the deploy role can only create roles that carry its own boundary
  # (iac/accounts/prod/oxide_periphery_deploy_boundary.tf), so every prod role gets it.
  permissions_boundary_arn = local.tier == "prod" ? "arn:aws:iam::${local.account_id}:policy/github-actions-oxide-periphery-prod-boundary" : null

  zone_name = {
    dev     = "dev.zk.money"
    staging = "staging.zk.money"
    prod    = "zk.money"
  }[local.tier]
}

# CloudFront certificates and CloudFront-scoped WAF ACLs must live in us-east-1. Tagged like the default provider.
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"

  default_tags {
    tags = {
      env             = local.tier
      peripheryTarget = var.environment
      project         = "obsidion-wallet"
      managedBy       = "terraform"
    }
  }
}

# The tier's alert topic from the app root (iac/zkmoney-app/ssm-facts.tf).
data "aws_ssm_parameter" "alert_topic_arn" {
  name = "/obsidion/${local.tier}/facts/observability/alert-topic-arn"
}

module "oxide_periphery" {
  source = "../modules/oxide-periphery"
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }

  target            = var.environment
  oxide_environment = local.oxide_environment
  tier              = local.tier
  account_id        = local.account_id
  region            = var.aws_region
  ssm_prefix        = local.periphery_names.ssmPath
  zone_name         = local.zone_name
  alarm_topic_arn   = data.aws_ssm_parameter.alert_topic_arn.insecure_value

  # The resolverGateway field of each Oxide environment's profile.
  resolver_gateway_capacity = {
    dev         = { reserved_concurrency = 60, provisioned_concurrency = 0, api_rate_limit = 5, api_burst_limit = 10 }
    devnext     = { reserved_concurrency = 60, provisioned_concurrency = 0, api_rate_limit = 5, api_burst_limit = 10 }
    postquantum = { reserved_concurrency = 60, provisioned_concurrency = 0, api_rate_limit = 5, api_burst_limit = 10 }
    staging     = { reserved_concurrency = 60, provisioned_concurrency = 0, api_rate_limit = 5, api_burst_limit = 10 }
    prod        = { reserved_concurrency = 100, provisioned_concurrency = 14, api_rate_limit = 5, api_burst_limit = 50 }
  }[var.environment]
  relayer_allow_unprofitable = local.relayer_allow_unprofitable
  l1_observer_token_symbols  = local.l1_observer_token_symbols
  global_otel_endpoint       = local.global_otel_endpoint

  resolver           = local.releases.resolver
  resolver_bootstrap = var.resolver_bootstrap
  relayers           = local.releases.relayers
  l1_observer        = local.releases.l1_observer

  permissions_boundary_arn = local.permissions_boundary_arn
}

# On the facts bus beside the backend's facts (ssm-facts.tf), for the image pipeline.
resource "aws_ssm_parameter" "image_fact" {
  for_each = module.oxide_periphery.image_repositories

  name  = "${local.periphery_names.factsPath}/images/${each.key}/repository-url"
  type  = "String"
  value = each.value
}

output "image_repositories" {
  description = "ECR repository URL of each service image."
  value       = module.oxide_periphery.image_repositories
}

output "shared_secret_arns" {
  description = "The services' shared secret containers, keyed by their env.json ref. An operator writes their values."
  value       = module.oxide_periphery.shared_secret_arns
}

output "resolver" {
  description = "The resolver's foundation and gateway outputs, keyed as oxide's resolver roots keyed them. Null without a resolver."
  value       = module.oxide_periphery.resolver
}

output "relayers" {
  description = "Each relayer's outputs, keyed by relayer ID, as oxide's relayer roots keyed them."
  value       = module.oxide_periphery.relayers
}

output "l1_observer" { value = module.oxide_periphery.l1_observer }
