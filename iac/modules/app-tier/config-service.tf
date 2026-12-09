# S3 + CloudFront static store for public wallet config profiles (profiles/<generation>/<version>.json
# and current.json), populated by the deploy's publisher, NOT by Terraform. Standalone — no container,
# DB, or module.core dependency.

module "config_service" {
  count  = var.enable_config_service ? 1 : 0
  source = "./modules/config-service"

  bucket_name         = coalesce(var.config_service_bucket_name, "${local.name_prefix}-config-service")
  aliases             = ["cdn.${var.service_domain_zone}"]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
  cors_policy_id      = var.share_cors_policy ? module.address_registry.cors_policy_id : null
}

resource "aws_route53_record" "config_service" {
  count = var.publish_dns && var.enable_config_service ? 1 : 0

  zone_id = data.aws_route53_zone.service.zone_id
  name    = "cdn.${var.service_domain_zone}"
  type    = "A"

  alias {
    name                   = module.config_service[0].distribution_domain
    zone_id                = "Z2FDTNDATAQYW2" # CloudFront's global hosted-zone ID (constant)
    evaluate_target_health = false
  }
}
