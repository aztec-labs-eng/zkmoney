# paylink-storage — serverless KV. The full stack (DynamoDB + Lambdas + API Gateway + CloudFront)
# lives in the paylink-api submodule.

module "paylink" {
  count  = var.enable_paylink ? 1 : 0
  source = "./modules/paylink-api"

  name_prefix = local.name_prefix

  # paylink.<suffix> (no -api) is the universal-link host serving the AASA file, hosted on Vercel
  # (packages/paylink-web) — this API must not contest it.
  alias               = "paylink-api.${var.service_domain_suffix}"
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
  web_acl_arn         = module.waf_cloudfront.web_acl_arn

  get_lambda_zip_path   = var.paylink_get_lambda_zip_path
  store_lambda_zip_path = var.paylink_store_lambda_zip_path
}

resource "aws_route53_record" "paylink" {
  count = var.publish_dns && var.enable_paylink ? 1 : 0

  zone_id = data.aws_route53_zone.service.zone_id
  name    = "paylink-api.${var.service_domain_suffix}"
  type    = "A"

  alias {
    name                   = module.paylink[0].distribution_domain
    zone_id                = module.paylink[0].hosted_zone_id
    evaluate_target_health = false
  }
}
