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
  # The edge cert is exactly *.<zone>, so preview hosts are single-label: wallet-pr-<n>.<zone>.
  preview_wildcard_alias = var.enable_web_wallet_previews ? "*.${var.service_domain_zone}" : null
  acm_certificate_arn    = aws_acm_certificate_validation.edge.certificate_arn
  secrets_path_prefix    = module.secrets["web-wallet"].path_prefix
  runtime_secret_arns    = [module.secrets["web-wallet"].arn_pattern, module.secrets["web-wallet"].path_arn]
  proxy_lambda_zip_path  = var.web_wallet_proxy_lambda_zip_path
  campaign_origin        = var.web_wallet_campaign_origin
  basic_auth_required    = var.web_wallet_basic_auth_required
  web_acl_arn            = module.waf_web_wallet[0].web_acl_arn

  svc_proxy_subnet_ids         = module.core.private_subnet_ids
  svc_proxy_security_group_ids = [aws_security_group.svc_proxy[0].id]
}

# The proxy runs in the private subnets so its egress is the tier's NAT, not a rotating address
# from the shared Lambda fleet. Egress only — nothing dials the proxy inside the VPC.
resource "aws_security_group" "svc_proxy" {
  count = var.enable_web_wallet ? 1 : 0

  name        = "${local.name_prefix}-svc-proxy"
  description = "web-wallet /svc proxy Lambda"
  vpc_id      = module.core.vpc_id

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
