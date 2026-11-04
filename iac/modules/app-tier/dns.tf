# The hosted zone belongs to the account root (iac/accounts/<tier>); this module reads its id by
# name. The wildcard cert exists twice — ALB consumes certs in its own region, CloudFront only
# us-east-1 — and the shared validation CNAME is idempotent via allow_overwrite.

data "aws_route53_zone" "service" {
  name = coalesce(var.dns_zone_name, var.service_domain_zone)
}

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

resource "aws_acm_certificate" "edge" {
  provider    = aws.us_east_1
  domain_name = "*.${var.service_domain_zone}"
  # The wildcard does not cover the apex, which the wallet distribution answers as the passkey RP
  # host and the short-link host.
  subject_alternative_names = local.web_wallet_apex ? [var.service_domain_zone] : []
  validation_method         = "DNS"

  lifecycle { create_before_destroy = true }
}

# A name and its wildcard share one validation record: one entry per record, keyed by the first
# domain in sort order (the wildcard).
resource "aws_route53_record" "edge_validation" {
  for_each = {
    for name, dvos in { for dvo in aws_acm_certificate.edge.domain_validation_options : dvo.resource_record_name => dvo... } :
    sort(dvos[*].domain_name)[0] => {
      name   = name
      record = dvos[0].resource_record_value
      type   = dvos[0].resource_record_type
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
