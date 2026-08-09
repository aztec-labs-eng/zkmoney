# Address registry — S3 + CloudFront static store for contract-address JSON
# (addresses/latest.json, addresses/<version>.json). Populated out-of-band by
# the contract-deploy workflow, NOT by Terraform. Standalone: no container, no
# DB, no ALB, no dependency on the ECS foundation (module.core).
#
# Services consume the raw CloudFront distribution_domain via
# ADDRESS_REGISTRY_URL (no DNS-propagation wait).

module "address_registry" {
  source = "./modules/address-registry"

  bucket_name         = var.address_registry_bucket_name
  aliases             = ["addresses.${var.service_domain_zone}"]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
}

resource "aws_route53_record" "address_registry" {
  count = var.publish_dns ? 1 : 0

  zone_id = data.aws_route53_zone.service.zone_id
  name    = "addresses.${var.service_domain_zone}"
  type    = "A"

  alias {
    name                   = module.address_registry.distribution_domain
    zone_id                = "Z2FDTNDATAQYW2" # CloudFront's global hosted-zone ID (constant)
    evaluate_target_health = false
  }
}
