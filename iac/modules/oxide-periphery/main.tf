# The Oxide periphery's services for one wallet target: the resolver gateway, the relayers and the L1 observer,
# with the target's OTel collector. Every AWS name starts with zkmoney- and follows the target, because the dev and
# devnext targets share an account with oxide's own v6-dev and devnext stacks. Metrics keep the Oxide environment.

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source                = "hashicorp/aws"
      version               = "~> 6.0"
      configuration_aliases = [aws.us_east_1]
    }
  }
}

locals {
  # dev, staging and prod are named like their tier and answer in the tier zone itself; devnext adds its name.
  resolver_domain = var.target == var.tier ? var.zone_name : "${var.target}.${var.zone_name}"
  otel_collector = {
    metrics_endpoint_url = module.otel_collector.metrics_endpoint_url
    security_group_id    = module.otel_collector.security_group_id
  }
}

data "aws_route53_zone" "tier" {
  name         = var.zone_name
  private_zone = false
}

module "resolver" {
  source = "./resolver"
  count  = var.resolver == null ? 0 : 1
  providers = {
    aws      = aws
    aws.use1 = aws.us_east_1
  }

  aws_region        = var.region
  environment       = var.oxide_environment
  target            = var.target
  operator_id       = var.resolver.operator_id
  bootstrap_enabled = var.resolver_bootstrap
  gateway           = var.resolver.gateway

  zone_id         = data.aws_route53_zone.tier.zone_id
  public_domain   = "${var.resolver.operator_id}.${local.resolver_domain}"
  origin_domain   = "origin-${var.resolver.operator_id}.${local.resolver_domain}"
  alarm_topic_arn = var.alarm_topic_arn

  gateway_reserved_concurrency    = var.resolver_gateway_capacity.reserved_concurrency
  gateway_provisioned_concurrency = var.resolver_gateway_capacity.provisioned_concurrency
  api_rate_limit                  = var.resolver_gateway_capacity.api_rate_limit
  api_burst_limit                 = var.resolver_gateway_capacity.api_burst_limit

  network = {
    vpc_id             = local.network.vpc_id
    public_subnet_ids  = local.network.public_subnet_ids
    service_subnet_ids = local.network.private_subnet_ids
    data_subnet_ids    = local.network.private_subnet_ids
  }
  repository                 = { url = module.image["resolver-service"].url, arn = module.image["resolver-service"].arn }
  shared_secret_arns         = local.shared_secret_arns
  shared_secrets_kms_key_arn = aws_kms_key.shared_secrets.arn
  otel_collector             = local.otel_collector
  permissions_boundary_arn   = var.permissions_boundary_arn
}

module "relayer" {
  source   = "./relayer"
  for_each = var.relayers

  aws_region               = var.region
  environment              = var.oxide_environment
  target                   = var.target
  relayer_id               = each.key
  ssm_prefix               = var.ssm_prefix
  image_digest             = each.value.image_digest
  portal                   = each.value.portal
  major_version            = each.value.major_version
  rollup_version           = each.value.rollup_version
  manifest_url             = each.value.manifest_url
  policy                   = each.value.policy
  aztec_node_url_parameter = each.value.aztec_node_url_parameter
  allow_unprofitable       = var.relayer_allow_unprofitable
  alarm_topic_arn          = var.alarm_topic_arn

  network = {
    vpc_id             = local.network.vpc_id
    public_subnet_ids  = local.network.public_subnet_ids
    service_subnet_ids = local.network.private_subnet_ids
  }
  repository                 = { url = module.image["oxide-relayer"].url, arn = module.image["oxide-relayer"].arn }
  shared_secret_arns         = local.shared_secret_arns
  shared_secrets_kms_key_arn = aws_kms_key.shared_secrets.arn
  otel_collector             = local.otel_collector
  permissions_boundary_arn   = var.permissions_boundary_arn
}

# The target's collector, as oxide's root runs its own (infra/root/otel_collector.tf).
module "otel_collector" {
  source = "./otel-collector"

  # Named after the target, so its names differ from oxide's own collector in the same account. The services send
  # their Oxide environment as deployment.environment.name themselves, so the collector never inserts this one.
  env_name   = "zkmoney-${var.target}"
  account_id = var.account_id
  region     = var.region
  ssm_prefix = var.ssm_prefix
  vpc_id     = local.network.vpc_id
  subnet_ids = local.network.private_subnet_ids

  # The root tags every resource of a target with peripheryTarget (iac/oxide-periphery/main.tf).
  aws_metrics_search_tag = { key = "peripheryTarget", value = var.target }

  producer_security_group_ids = merge(
    { "l1-observer" = module.l1_observer.security_group_id },
    var.resolver == null ? {} : { "resolver-gateway" = module.resolver[0].gateway_security_group_id },
    { for id in keys(var.relayers) : "relayer-${id}" => module.relayer[id].relayer_security_group_id },
  )

  alarm_sns_topic_arn       = var.alarm_topic_arn
  heartbeat_missing_minutes = 15

  # Null keeps the environment CloudWatch-only. Set only after <ssm_prefix>/secrets/global-otel-api-key exists.
  global_otel_endpoint = var.global_otel_endpoint

  permissions_boundary_arn = var.permissions_boundary_arn
}
