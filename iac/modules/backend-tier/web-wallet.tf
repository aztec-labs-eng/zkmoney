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
  # The shared edge ACL (E10): fronts the /svc/* proxy to a Lambda URL with no reserved
  # concurrency. Safe for /svc/account — that traffic already clears this ACL on the
  # account-service distribution today.
  web_acl_arn = module.waf_cloudfront.web_acl_arn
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
