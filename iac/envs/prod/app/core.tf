# core.tf — the prod tier's shared foundation:
#   1. DNS + edge/ALB certs (used by address-registry + every ECS service)
#   2. the ECS foundation: VPC, ALB, RDS, ECS cluster, ECR, CloudFront WAF


# ─── DNS + certs ─────────────────────────────────────────────────────────────
# The zk.money zone lives in the prod account (managed by iac/envs/prod/core; prod is the
# apex, not a delegated subzone), so we look it up and add records directly — no
# cross-account plays. The wildcard cert exists twice: us-east-1 for CloudFront
# (its hard requirement) and eu-west-2 for the ALB (regional). Both validate
# *.zk.money in the same zone; the shared validation CNAME is idempotent via
# allow_overwrite.

data "aws_route53_zone" "service" {
  name = var.service_domain_zone
}

resource "aws_acm_certificate" "edge" {
  provider          = aws.us_east_1
  domain_name       = "*.${var.service_domain_zone}"
  validation_method = "DNS"

  lifecycle { create_before_destroy = true }
}

resource "aws_route53_record" "edge_validation" {
  for_each = {
    for dvo in aws_acm_certificate.edge.domain_validation_options :
    dvo.domain_name => {
      name   = dvo.resource_record_name
      record = dvo.resource_record_value
      type   = dvo.resource_record_type
    }
  }

  zone_id         = data.aws_route53_zone.service.zone_id
  name            = each.value.name
  type            = each.value.type
  records         = [each.value.record]
  ttl             = 60
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "edge" {
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.edge.arn
  validation_record_fqdns = [for r in aws_route53_record.edge_validation : r.fqdn]
}

# Regional (eu-west-2) twin of the edge cert, for the core-backend ALB HTTPS
# listener. ALB certs are regional so it can't be shared with CloudFront.
resource "aws_acm_certificate" "alb" {
  domain_name       = "*.${var.service_domain_zone}"
  validation_method = "DNS"

  lifecycle { create_before_destroy = true }
}

resource "aws_route53_record" "alb_validation" {
  for_each = {
    for dvo in aws_acm_certificate.alb.domain_validation_options :
    dvo.domain_name => {
      name   = dvo.resource_record_name
      record = dvo.resource_record_value
      type   = dvo.resource_record_type
    }
  }

  zone_id         = data.aws_route53_zone.service.zone_id
  name            = each.value.name
  type            = each.value.type
  records         = [each.value.record]
  ttl             = 60
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "alb" {
  certificate_arn         = aws_acm_certificate.alb.arn
  validation_record_fqdns = [for r in aws_route53_record.alb_validation : r.fqdn]
}

# ─── ECS foundation ──────────────────────────────────────────────────────────
# Shared foundation for the backend services. account-service is the only one
# wired up so far; email-registry is deferred (its *.tf file is commented out —
# see the runbook's "Re-enabling deferred services" section).

# ALB ingress lock: only accept traffic proxied through CloudFront edge nodes;
# direct ALB-hostname hits get TCP RST.
data "aws_ec2_managed_prefix_list" "cloudfront_origins" {
  name = "com.amazonaws.global.cloudfront.origin-facing"
}

module "core" {
  source = "../../../modules/core-backend"

  name_prefix                 = local.name_prefix
  azs                         = ["${var.aws_region}a", "${var.aws_region}b"]
  alb_certificate_arn         = aws_acm_certificate_validation.alb.certificate_arn
  alb_ingress_prefix_list_ids = [data.aws_ec2_managed_prefix_list.cloudfront_origins.id]
  alb_idle_timeout_seconds    = 180 # long account-service onboarding/proving (default 60); keep >= CloudFront origin_read_timeout

  # Prod sizing (vs staging's cost-optimized defaults). Revisit under real load.
  single_nat_gateway      = false          # one NAT per AZ (HA; ~$32/mo more than single)
  db_multi_az             = true           # synchronous standby in the 2nd AZ
  db_instance_class       = "db.t4g.small" # bump from micro
  db_deletion_protection  = true
  db_skip_final_snapshot  = false # never true on prod
  ecs_enable_fargate_spot = false # prod services pin on-demand FARGATE
}

# Shared image repo (IMMUTABLE). Per-service tags: account-service-<sha>, etc.
module "ecr" {
  source = "../../../modules/ecr-repo"
  name   = local.name_prefix
}

# CloudFront-scoped WAF (must be us-east-1). Attached by each service's
# cloudfront-origin via web_acl_arn — except account-service, which carries its
# own ACL with per-route rate rules (account-service.tf).
module "waf_cloudfront" {
  source = "../../../modules/waf-managed"
  providers = {
    aws = aws.us_east_1
  }

  name        = "${local.name_prefix}-cloudfront"
  description = "CloudFront WAF - covers the public prod services. account-service has a dedicated ACL"
  scope       = "CLOUDFRONT"

  rate_limit_per_5min = 5000
  # Off deliberately: this is a privacy wallet — the AnonymousIpList blocks Tor /
  # VPN / hosting ranges, i.e. exactly the users the product serves. Revisit only
  # with a concrete abuse signal.
  block_anonymous_ips = false
}

# Shared origin-verify secret. Each CloudFront distribution injects it as the
# `x-origin-verify` header on every origin request; each service's ALB listener
# rule requires it. The CloudFront-origin prefix list only proves traffic came
# from *some* CloudFront distribution — this proves it came through *ours*, so an
# attacker who points their own distribution at the public ALB matches no rule
# and gets the listener's 404. Rotate by tainting this resource (re-applies the
# header and the rule in one plan). Alphanumeric only: an ALB http-header match
# treats `*`/`?` as wildcards.
resource "random_password" "origin_verify" {
  length  = 48
  special = false
}

# ─── Bastion / DB bootstrap ──────────────────────────────────────────────────
# The bastion exists to bootstrap RDS (created above by module.core). Per-service
# databases, LOGIN roles, and the DATABASE_URL SSM values are created out-of-band
# by iac/scripts/rds-bootstrap.sh (run on the bastion via SSM Session Manager
# with TIER=prod; its SERVICES list covers account-service for the initial launch
# — email-registry is deferred), NOT by Terraform.

module "bastion" {
  source = "../../../modules/bastion"

  name_prefix = local.name_prefix
  vpc_id      = module.core.vpc_id
  subnet_id   = module.core.private_subnet_ids[0]
}

# Postgres from the bastion. Cross-module rule kept at the env layer so neither
# module owns the other's security group.
resource "aws_vpc_security_group_ingress_rule" "rds_ingress_from_bastion" {
  security_group_id            = module.core.rds_security_group_id
  referenced_security_group_id = module.bastion.security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  description                  = "Postgres from bastion (rds-bootstrap.sh + ad-hoc psql)"
}

# Inputs rds-bootstrap.sh reads (exported in the bastion SSM session).
output "bastion_instance_id" {
  description = "SSM start-session target for running rds-bootstrap.sh."
  value       = module.bastion.instance_id
}

output "rds_master_secret_arn" {
  value = module.core.rds_master_secret_arn
}

output "rds_endpoint" {
  value = module.core.rds_endpoint
}

output "rds_port" {
  value = module.core.rds_port
}
