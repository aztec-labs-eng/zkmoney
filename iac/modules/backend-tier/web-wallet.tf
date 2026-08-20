# S3 + CloudFront host for the built web wallet, populated by the publish script
# (deployctl web deploy), NOT by Terraform. The alias is the passkey RP ID — permanent once users
# onboard against it. Standalone — no container, DB, ALB, or module.core dependency; the /svc/*
# behavior reaches its upstreams through the module's generic proxy Lambda, whose route table
# lives in the web-wallet/ secret bundle (iac/secrets/manifest.json).

module "web_wallet" {
  count  = var.enable_web_wallet ? 1 : 0
  source = "./modules/web-wallet"

  bucket_name           = "${local.name_prefix}-web-wallet"
  aliases               = ["wallet.${var.service_domain_zone}"]
  acm_certificate_arn   = aws_acm_certificate_validation.edge.certificate_arn
  secrets_path_prefix   = module.secrets["web-wallet"].path_prefix
  runtime_secret_arns   = [module.secrets["web-wallet"].arn_pattern, module.secrets["web-wallet"].path_arn]
  proxy_lambda_zip_path = var.web_wallet_proxy_lambda_zip_path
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
