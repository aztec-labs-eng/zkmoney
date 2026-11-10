# Application services and hosting for an environment or playground deployment.

locals {
  environment_prefix  = var.env == "playground" ? "plyg" : var.env
  name_prefix         = "obsidion-${local.environment_prefix}${var.deployment == null ? "" : "-${var.deployment}"}"
  ssm_prefix          = "/obsidion/${local.environment_prefix}${var.deployment == null ? "" : "/deployments/${var.deployment}"}"
  core                = var.foundation == null ? module.core[0] : var.foundation.core
  ecr_url             = var.foundation == null ? module.ecr[0].url : var.foundation.ecr_url
  buildcache_url      = var.foundation == null ? one(module.ecr_buildcache[*].url) : var.foundation.buildcache_url
  bastion_instance_id = var.foundation == null ? module.bastion[0].instance_id : var.foundation.bastion_instance_id

  config_profile_url = var.enable_config_service ? "${module.config_service[0].profiles_base_url}${var.config_profile_generation}/current.json" : ""

  # IAM namespaces only — the key-level surface is iac/secrets/manifest.json and
  # iac/scripts/seed-secrets.sh writes those values. Task roles are scoped to /common/ plus their
  # own service path.
  secret_services = concat(
    ["common", "account-service"],
    var.enable_zkmoney_api ? ["zkmoney-api"] : [],
    var.enable_web_wallet ? ["web-wallet"] : [],
    var.enable_ohttp_gateway ? ["ohttp-gateway"] : [],
  )
}

module "secrets" {
  for_each = toset(local.secret_services)
  source   = "../lib/service-secret"

  env       = var.env
  service   = each.key
  namespace = local.ssm_prefix
}

# ─── Origin lockdown secret ──────────────────────────────────────────────────
# Each distribution injects x-origin-verify on origin requests and each service's ALB listener rule
# requires it; rotate by tainting. Alphanumeric only — an ALB http-header match treats `*`/`?` as
# wildcards.

resource "random_password" "origin_verify" {
  count = var.origin_verify_enabled ? 1 : 0

  length  = 48
  special = false
}

locals {
  # "" disables the listener-rule condition (ecs-service treats empty as off);
  # null falls back to the cloudfront-origin default ([]).
  origin_verify_secret = var.origin_verify_enabled ? random_password.origin_verify[0].result : ""
  origin_verify_headers = var.origin_verify_enabled ? [
    { name = "x-origin-verify", value = random_password.origin_verify[0].result }
  ] : null
}

# ─── Foundational shared layer ───────────────────────────────────────────────

# ALB ingress lock: only accept traffic proxied through CloudFront edge nodes;
# direct ALB-hostname hits get TCP RST.
data "aws_ec2_managed_prefix_list" "cloudfront_origins" {
  name = "com.amazonaws.global.cloudfront.origin-facing"
}

module "core" {
  count  = var.foundation == null ? 1 : 0
  source = "./modules/core"

  name_prefix         = local.name_prefix
  azs                 = var.azs
  alb_certificate_arn = aws_acm_certificate_validation.alb.certificate_arn

  alb_ingress_prefix_list_ids = [data.aws_ec2_managed_prefix_list.cloudfront_origins.id]

  single_nat_gateway       = var.single_nat_gateway
  db_multi_az              = var.db_multi_az
  db_apply_immediately     = var.db_apply_immediately
  db_instance_class        = var.db_instance_class
  db_skip_final_snapshot   = false
  db_deletion_protection   = true
  ecs_enable_fargate_spot  = var.ecs_enable_fargate_spot
  alb_idle_timeout_seconds = var.alb_idle_timeout_seconds
}

# ─── Shared ECR repo (one per tier) ──────────────────────────────────────────
# Per-service tags (`account-service-<sha>`, `zkmoney-api-<sha>`) keep history
# separate without paying the ceremony of one repo per service.

module "ecr" {
  count  = var.foundation == null ? 1 : 0
  source = "../lib/ecr-repo"
  name   = local.name_prefix
}

module "ecr_buildcache" {
  count  = var.create_buildcache_repo && var.foundation == null ? 1 : 0
  source = "../lib/ecr-repo"

  name = "${local.name_prefix}-buildcache"

  image_tag_mutability = "MUTABLE"
  # One overwritten tag per cache scope — no need for deep retention.
  keep_image_count = 10
}

# ─── Bastion (RDS bootstrap + ad-hoc psql) ──────────────────────────────────

module "bastion" {
  count  = var.foundation == null ? 1 : 0
  source = "../lib/bastion"

  name_prefix = local.name_prefix
  vpc_id      = local.core.vpc_id
  subnet_id   = local.core.private_subnet_ids[0]
}

# Bastion to RDS on 5432. Cross-module rule: lives at the tier layer so neither
# module owns the other's SG.
resource "aws_vpc_security_group_ingress_rule" "rds_ingress_from_bastion" {
  count                        = var.foundation == null ? 1 : 0
  security_group_id            = local.core.rds_security_group_id
  referenced_security_group_id = module.bastion[0].security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  description                  = "Postgres from bastion (rds-bootstrap.sh + ad-hoc psql)"
}
