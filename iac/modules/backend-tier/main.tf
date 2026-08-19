# The whole backend stack for one tier (staging or prod). Every tier difference is an input, so a
# staging plan exercises the exact code prod applies.

locals {
  name_prefix = "obsidion-${var.env}"

  # Everything X sign-in derives from the single account_service_enabled_services input so the
  # three coupled settings cannot drift — config.ts throws when they disagree.
  account_service_sub_services = [for s in split(",", var.account_service_enabled_services) : trimspace(s)]
  account_service_xauth        = contains(local.account_service_sub_services, "xauth")

  # Browsers cannot do App Attest, so x-session is their credential — paired with app-attest so
  # iOS keeps working on the same instance.
  account_service_accepted_credentials = local.account_service_xauth ? "app-attest,x-session" : "app-attest"
  account_service_browser_capable      = var.account_service_ens_domain != null

  # IAM namespaces only — the key-level surface lives in iac/secrets/manifest.json (GitHub
  # Environments seed it; sync-secrets.sh is the only SSM writer). Task roles are scoped to
  # /common/ plus their own service path.
  secret_services = concat(
    ["common", "account-service"],
    var.enable_oidc_jwk_cron ? ["oidc-jwk-cron"] : [],
    var.enable_zkmoney_api ? ["zkmoney-api"] : [],
    var.enable_web_wallet ? ["web-wallet"] : [],
  )
}

module "secrets" {
  for_each = toset(local.secret_services)
  source   = "../lib/service-secret"

  env     = var.env
  service = each.key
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
  source = "./modules/core"

  name_prefix         = local.name_prefix
  azs                 = var.azs
  alb_certificate_arn = aws_acm_certificate_validation.alb.certificate_arn

  alb_ingress_prefix_list_ids = [data.aws_ec2_managed_prefix_list.cloudfront_origins.id]

  single_nat_gateway       = var.single_nat_gateway
  db_multi_az              = var.db_multi_az
  db_instance_class        = var.db_instance_class
  db_skip_final_snapshot   = false
  db_deletion_protection   = true
  ecs_enable_fargate_spot  = var.ecs_enable_fargate_spot
  alb_idle_timeout_seconds = var.alb_idle_timeout_seconds
}

# ─── Shared ECR repo (one per tier) ──────────────────────────────────────────
# Per-service tags (`oidc-jwk-cron-<sha>`, `account-service-<sha>`, …) keep history
# separate without paying the ceremony of one repo per service.

module "ecr" {
  source = "../lib/ecr-repo"
  name   = local.name_prefix
}

module "ecr_buildcache" {
  count  = var.create_buildcache_repo ? 1 : 0
  source = "../lib/ecr-repo"

  name = "${local.name_prefix}-buildcache"

  image_tag_mutability = "MUTABLE"
  # One overwritten tag per cache scope — no need for deep retention.
  keep_image_count = 10
}

# ─── Bastion (RDS bootstrap + ad-hoc psql) ──────────────────────────────────

module "bastion" {
  source = "../lib/bastion"

  name_prefix = local.name_prefix
  vpc_id      = module.core.vpc_id
  subnet_id   = module.core.private_subnet_ids[0]
}

# Bastion to RDS on 5432. Cross-module rule: lives at the tier layer so neither
# module owns the other's SG.
resource "aws_vpc_security_group_ingress_rule" "rds_ingress_from_bastion" {
  security_group_id            = module.core.rds_security_group_id
  referenced_security_group_id = module.bastion.security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  description                  = "Postgres from bastion (rds-bootstrap.sh + ad-hoc psql)"
}
