# S3 + CloudFront host for the built web wallet, populated by the publish script
# (deployctl web deploy), NOT by Terraform. The alias is the passkey RP ID — permanent once users
# onboard against it. Standalone — no container, DB, ALB, or module.core dependency; the /svc/*
# behavior reaches its upstreams through the module's generic proxy Lambda, whose route table
# lives in the web-wallet/ secret bundle (iac/secrets/manifest.json).

module "web_wallet" {
  count  = var.enable_web_wallet ? 1 : 0
  source = "./modules/web-wallet"

  bucket_name = "${local.name_prefix}-web-wallet"
  aliases     = ["wallet.${var.service_domain_zone}"]
  # The edge cert's wildcard is *.<zone>, so preview hosts are single-label: wallet-pr-<n>.<zone>.
  preview_wildcard_alias = var.enable_web_wallet_previews ? "*.${var.service_domain_zone}" : null
  acm_certificate_arn    = aws_acm_certificate_validation.edge.certificate_arn
  secrets_path_prefix    = module.secrets["web-wallet"].path_prefix
  runtime_secret_arns    = [module.secrets["web-wallet"].arn_pattern, module.secrets["web-wallet"].path_arn]
  proxy_lambda_zip_path  = var.web_wallet_proxy_lambda_zip_path
  basic_auth_required    = var.web_wallet_basic_auth_required
  ios_link_apps          = var.web_wallet_ios_link_apps
  android_link_apps      = var.web_wallet_android_link_apps
  web_acl_arn            = one(module.waf_web_wallet[*].web_acl_arn)

  svc_proxy_subnet_ids         = local.core.private_subnet_ids
  svc_proxy_security_group_ids = [aws_security_group.svc_proxy[0].id]
}

# The proxy runs in the private subnets so its egress is the tier's NAT, not a rotating address
# from the shared Lambda fleet. Egress only — nothing dials the proxy inside the VPC.
resource "aws_security_group" "svc_proxy" {
  count = var.enable_web_wallet ? 1 : 0

  name        = "${local.name_prefix}-svc-proxy"
  description = "web-wallet /svc proxy Lambda"
  vpc_id      = local.core.vpc_id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = { Name = "${local.name_prefix}-svc-proxy" }
}

# Wildcard record for preview hosts. Specific records (api., wallet., addresses., cdn.) win over
# the wildcard, so only unclaimed subdomains land on the shared preview distribution.
resource "aws_route53_record" "web_wallet_previews" {
  count = var.publish_dns && var.enable_web_wallet && var.enable_web_wallet_previews ? 1 : 0

  zone_id = data.aws_route53_zone.service.zone_id
  name    = "*.${var.service_domain_zone}"
  type    = "A"

  alias {
    name                   = module.web_wallet[0].preview_distribution_domain
    zone_id                = "Z2FDTNDATAQYW2" # CloudFront's global hosted-zone ID (constant)
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "web_wallet" {
  count = var.publish_dns && var.enable_web_wallet ? 1 : 0

  zone_id = data.aws_route53_zone.service.zone_id
  name    = "wallet.${var.service_domain_zone}"
  type    = "A"

  alias {
    name                   = module.web_wallet[0].distribution_domain
    zone_id                = "Z2FDTNDATAQYW2" # CloudFront's global hosted-zone ID (constant)
    evaluate_target_health = false
  }
}

# ─── Prod-backed previews ────────────────────────────────────────────────────
# Wallet PR bundles built against prod's backend, hosted under a delegated zone with a separate passkey RP.

locals {
  web_wallet_prod_previews_enabled = var.enable_web_wallet && var.web_wallet_prod_preview_zone != null
}

data "aws_route53_zone" "web_wallet_prod_previews" {
  count = local.web_wallet_prod_previews_enabled ? 1 : 0
  name  = var.web_wallet_prod_preview_zone
}

resource "aws_acm_certificate" "web_wallet_prod_previews" {
  count = local.web_wallet_prod_previews_enabled ? 1 : 0

  provider                  = aws.us_east_1
  domain_name               = "*.${var.web_wallet_prod_preview_zone}"
  subject_alternative_names = [var.web_wallet_prod_preview_zone]
  validation_method         = "DNS"

  lifecycle { create_before_destroy = true }
}

# Keyed by the wildcard's name, which a certificate replacement leaves known; the apex shares its
# validation record.
resource "aws_route53_record" "web_wallet_prod_previews_validation" {
  for_each = {
    for name in local.web_wallet_prod_previews_enabled ? ["*.${var.web_wallet_prod_preview_zone}"] : [] :
    name => one([
      for dvo in flatten(aws_acm_certificate.web_wallet_prod_previews[*].domain_validation_options) : dvo
      if dvo.domain_name == name
    ])
  }

  zone_id         = data.aws_route53_zone.web_wallet_prod_previews[0].zone_id
  name            = each.value.resource_record_name
  type            = each.value.resource_record_type
  records         = [each.value.resource_record_value]
  ttl             = 60
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "web_wallet_prod_previews" {
  count = local.web_wallet_prod_previews_enabled ? 1 : 0

  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.web_wallet_prod_previews[0].arn
  validation_record_fqdns = [for r in aws_route53_record.web_wallet_prod_previews_validation : r.fqdn]
}

module "web_wallet_prod_previews" {
  count  = local.web_wallet_prod_previews_enabled ? 1 : 0
  source = "./modules/web-wallet/preview-host"

  bucket_name             = "${local.name_prefix}-web-wallet-prod-previews"
  wildcard_alias          = "*.${var.web_wallet_prod_preview_zone}"
  rp_host                 = var.web_wallet_prod_preview_zone
  ios_apps                = var.web_wallet_prod_preview_ios_apps
  basic_auth_required     = false
  acm_certificate_arn     = aws_acm_certificate_validation.web_wallet_prod_previews[0].certificate_arn
  svc_proxy_origin_domain = module.web_wallet[0].svc_proxy_origin_domain
  svc_proxy_origin_verify = module.web_wallet[0].svc_proxy_origin_verify
  web_acl_arn             = one(module.waf_web_wallet_prod_previews[*].web_acl_arn)
}

resource "aws_route53_record" "web_wallet_prod_previews" {
  count = var.publish_dns && local.web_wallet_prod_previews_enabled ? 1 : 0

  zone_id = data.aws_route53_zone.web_wallet_prod_previews[0].zone_id
  name    = "*.${var.web_wallet_prod_preview_zone}"
  type    = "A"

  alias {
    name                   = module.web_wallet_prod_previews[0].distribution_domain
    zone_id                = "Z2FDTNDATAQYW2" # CloudFront's global hosted-zone ID (constant)
    evaluate_target_health = false
  }
}

# The passkey RP, which answers only its well-known documents.
resource "aws_route53_record" "web_wallet_prod_preview_rp" {
  count = var.publish_dns && local.web_wallet_prod_previews_enabled ? 1 : 0

  zone_id = data.aws_route53_zone.web_wallet_prod_previews[0].zone_id
  name    = var.web_wallet_prod_preview_zone
  type    = "A"

  alias {
    name                   = module.web_wallet_prod_previews[0].distribution_domain
    zone_id                = "Z2FDTNDATAQYW2" # CloudFront's global hosted-zone ID (constant)
    evaluate_target_health = false
  }
}
