# The resolver gateway, relayers, L1 observer and OTel collector of this target (services.md). targets.json maps
# the target to its Oxide environment and holds the path patterns the deployer and the workflows also derive from.
# Every AWS name follows the target; metrics keep the Oxide environment.

locals {
  periphery         = jsondecode(file("${path.module}/targets.json"))
  oxide_environment = local.periphery.targets[var.environment].oxideEnvironment
  periphery_names = {
    for key, pattern in local.periphery.names :
    key => replace(replace(pattern, "<target>", var.environment), "<tier>", local.periphery.targets[var.environment].tier)
  }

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
    dev     = { reserved_concurrency = 60, provisioned_concurrency = 0, api_rate_limit = 5, api_burst_limit = 10 }
    devnext = { reserved_concurrency = 60, provisioned_concurrency = 0, api_rate_limit = 5, api_burst_limit = 10 }
    staging = { reserved_concurrency = 60, provisioned_concurrency = 0, api_rate_limit = 5, api_burst_limit = 10 }
    prod    = { reserved_concurrency = 100, provisioned_concurrency = 14, api_rate_limit = 5, api_burst_limit = 50 }
  }[var.environment]
  # The allowUnprofitableRelayer field of each Oxide environment's profile. prod runs no relayer.
  relayer_allow_unprofitable = var.environment != "prod"
  # Off until the target's switch-over has copied the cursor and the state files of oxide's observer.
  l1_observer_schedule_enabled = false
  # The l1ObserverTokenSymbols field of each Oxide environment's profile.
  l1_observer_token_symbols = var.environment == "dev" ? ["TST", "sUSDS"] : []

  resolver           = local.releases.resolver
  resolver_bootstrap = var.resolver_bootstrap
  relayers           = local.releases.relayers
  l1_observer        = local.releases.l1_observer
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
