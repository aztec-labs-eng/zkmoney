# The campaign's DNS and certificates, in the zone the account root owns (iac/accounts/<env>, read
# by name): the API's regional certificate, the CDN's us-east-1 one, their validation CNAMEs, the
# CAA records ACM needs beneath the Vercel CNAME, and the front end's CNAME. The API and CDN alias
# records sit next to their targets (api.tf, cdn.tf).

locals {
  zone_names = { dev = "dev.zk.money", staging = "staging.zk.money", prod = "zk.money" }

  default_web_domains = { dev = "launch.dev.zk.money", staging = "launch.staging.zk.money" }
  web_domain = var.web_domain == "" ? null : (
    var.web_domain != null ? var.web_domain : lookup(local.default_web_domains, var.environment, null)
  )

  dns_enabled = local.api_domain != null || local.cdn_domain != null || local.web_domain != null
}

data "aws_route53_zone" "env" {
  count = local.dns_enabled ? 1 : 0
  name  = local.zone_names[var.environment]
}

locals {
  zone_id = one(data.aws_route53_zone.env[*].zone_id)
}

# The web hostname's CNAME to Vercel hands the CAA climb to Vercel's policy (no Amazon), which blocks
# ACM issuance for every name beneath it. Explicit CAA at the exact hostnames short-circuits the climb.
resource "aws_route53_record" "caa" {
  for_each = toset([for d in [local.api_domain, local.cdn_domain] : d if d != null])
  zone_id  = local.zone_id
  name     = each.value
  type     = "CAA"
  ttl      = 300
  records = [
    "0 issue \"amazon.com\"",
    "0 issue \"amazontrust.com\"",
    "0 issue \"awstrust.com\"",
    "0 issue \"amazonaws.com\"",
  ]
}

# Regional API Gateway domains need a same-region certificate.
resource "aws_acm_certificate" "api" {
  count             = local.api_domain != null ? 1 : 0
  domain_name       = local.api_domain
  validation_method = "DNS"

  depends_on = [aws_route53_record.caa]

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "api_validation" {
  for_each = local.api_domain != null ? {
    for dvo in aws_acm_certificate.api[0].domain_validation_options : dvo.domain_name => {
      name   = dvo.resource_record_name
      type   = dvo.resource_record_type
      record = dvo.resource_record_value
    }
  } : {}

  zone_id         = local.zone_id
  name            = each.value.name
  type            = each.value.type
  ttl             = 60
  records         = [each.value.record]
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "api" {
  count                   = local.api_domain != null ? 1 : 0
  certificate_arn         = aws_acm_certificate.api[0].arn
  validation_record_fqdns = [for r in aws_route53_record.api_validation : r.fqdn]
}

# CloudFront accepts viewer certificates from us-east-1 only.
resource "aws_acm_certificate" "cdn" {
  count             = local.cdn_domain != null ? 1 : 0
  provider          = aws.us_east_1
  domain_name       = local.cdn_domain
  validation_method = "DNS"

  depends_on = [aws_route53_record.caa]

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "cdn_validation" {
  for_each = local.cdn_domain != null ? {
    for dvo in aws_acm_certificate.cdn[0].domain_validation_options : dvo.domain_name => {
      name   = dvo.resource_record_name
      type   = dvo.resource_record_type
      record = dvo.resource_record_value
    }
  } : {}

  zone_id         = local.zone_id
  name            = each.value.name
  type            = each.value.type
  ttl             = 60
  records         = [each.value.record]
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "cdn" {
  count                   = local.cdn_domain != null ? 1 : 0
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.cdn[0].arn
  validation_record_fqdns = [for r in aws_route53_record.cdn_validation : r.fqdn]
}

# The Vercel-hosted front end. Vercel provisions TLS once the domain is also added to the project.
resource "aws_route53_record" "web" {
  count   = local.web_domain != null ? 1 : 0
  zone_id = local.zone_id
  name    = local.web_domain
  type    = "CNAME"
  ttl     = 300
  records = [var.web_vercel_target]
}
