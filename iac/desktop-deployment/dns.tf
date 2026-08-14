# The hosted zone is provisioned by the account roots (prod's zk.money in iac/accounts/prod,
# staging's delegated staging.zk.money out-of-band); Terraform discovers its ID via data source.
#
# A per-host cert rather than the backend tier's `*.<zone>` wildcard: this root owns dl.<zone> end to
# end, so a download publish never depends on the backend tier's state or apply cadence.

data "aws_route53_zone" "service" {
  name = local.service_domain_zone
}

resource "aws_acm_certificate" "downloads" {
  provider          = aws.us_east_1
  domain_name       = local.downloads_host
  validation_method = "DNS"

  lifecycle { create_before_destroy = true }
}

resource "aws_route53_record" "downloads_validation" {
  for_each = {
    for dvo in aws_acm_certificate.downloads.domain_validation_options :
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

resource "aws_acm_certificate_validation" "downloads" {
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.downloads.arn
  validation_record_fqdns = [for r in aws_route53_record.downloads_validation : r.fqdn]
}

resource "aws_route53_record" "downloads" {
  count = var.publish_dns ? 1 : 0

  zone_id = data.aws_route53_zone.service.zone_id
  name    = local.downloads_host
  type    = "A"

  alias {
    name                   = module.desktop_downloads.distribution_domain
    zone_id                = "Z2FDTNDATAQYW2" # CloudFront's global hosted-zone ID (constant)
    evaluate_target_health = false
  }
}

# The distribution enables IPv6, so it gets the matching AAAA — an installer download from an
# IPv6-only network would otherwise fail.
resource "aws_route53_record" "downloads_v6" {
  count = var.publish_dns ? 1 : 0

  zone_id = data.aws_route53_zone.service.zone_id
  name    = local.downloads_host
  type    = "AAAA"

  alias {
    name                   = module.desktop_downloads.distribution_domain
    zone_id                = "Z2FDTNDATAQYW2"
    evaluate_target_health = false
  }
}
