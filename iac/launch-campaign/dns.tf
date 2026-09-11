# The campaign's DNS and certificates, in the zone the account root owns (iac/accounts/<env>, read
# by name): the API's regional certificate, the CDN's and the parallel front end's us-east-1 ones,
# their validation CNAMEs, the CAA records ACM needs beneath the Vercel CNAME, the Vercel front
# end's CNAME, and the parallel host's alias records. The API and CDN alias records sit next to
# their targets (api.tf, cdn.tf).

locals {
  zone_names = { dev = "dev.zk.money", staging = "staging.zk.money", prod = "zk.money" }

  # Vercel still fronts the dev tier; staging cut over to its distribution on 2026-09-07.
  default_web_domains = { dev = "launch.dev.zk.money" }
  web_domain = var.web_domain == "" ? null : (
    var.web_domain != null ? var.web_domain : lookup(local.default_web_domains, var.environment, null)
  )

  # Staging/prod use their canonical names; dev keeps a parallel AWS host.
  default_site_domains = {
    dev     = "launch-aws.dev.zk.money"
    staging = "launch.staging.zk.money"
    prod    = "launch.zk.money"
  }
  # Staging cut over, so its invite host takes the canonical name; the exact record and CloudFront
  # alias win over the wallet previews' *.staging.zk.money in the same account. Dev still runs
  # beside Vercel, so it keeps the -aws suffix.
  # No prod entry: the invite distribution's function runs in invite mode, which never reads the
  # basic-auth key, so a default would open invite.zk.money the moment origin-secret exists. Prod's
  # host is enabled deliberately at launch, with -var invite_domain=invite.zk.money.
  default_invite_domains = {
    dev     = "invite-aws.dev.zk.money"
    staging = "invite.staging.zk.money"
  }
  default_preview_domains = {
    staging = "*.launch.staging.zk.money"
  }
  site_domain = var.site_domain == "" ? null : (
    var.site_domain != null ? var.site_domain : lookup(local.default_site_domains, var.environment, null)
  )
  invite_domain = var.invite_domain == "" ? null : (
    var.invite_domain != null ? var.invite_domain : lookup(local.default_invite_domains, var.environment, null)
  )
  preview_domain = var.preview_domain == "" ? null : (
    var.preview_domain != null ? var.preview_domain : lookup(local.default_preview_domains, var.environment, null)
  )
  # The invite host rides on the site certificate, so it needs the site hostname.
  invite_enabled    = local.site_domain != null && local.invite_domain != null
  preview_enabled   = local.preview_domain != null
  preview_host_zone = local.preview_domain == null ? null : trimprefix(local.preview_domain, "*.")

  dns_enabled = local.api_domain != null || local.cdn_domain != null || local.web_domain != null || local.site_domain != null || local.preview_domain != null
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
  for_each = toset([for d in [local.api_domain, local.cdn_domain, local.site_domain, local.invite_domain, local.preview_host_zone] : d if d != null])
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

# One us-east-1 certificate for the parallel site and, when enabled, its invite host; both
# CloudFront distributions use it. site_certificate_arn replaces it wholesale (cutover).
locals {
  issue_site_certificate = local.site_domain != null && var.site_certificate_arn == null
}

resource "aws_acm_certificate" "site" {
  count                     = local.issue_site_certificate ? 1 : 0
  provider                  = aws.us_east_1
  domain_name               = local.site_domain
  subject_alternative_names = concat(local.invite_enabled ? [local.invite_domain] : [], var.site_aliases)
  validation_method         = "DNS"

  depends_on = [aws_route53_record.caa]

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "site_validation" {
  for_each = local.issue_site_certificate ? {
    for dvo in aws_acm_certificate.site[0].domain_validation_options : dvo.domain_name => {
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

resource "aws_acm_certificate_validation" "site" {
  count                   = local.issue_site_certificate ? 1 : 0
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.site[0].arn
  validation_record_fqdns = [for r in aws_route53_record.site_validation : r.fqdn]
}

# The preview wildcard is one label deeper than the site's certificate and remains staging-only, so
# it gets its own certificate rather than changing or constraining the canonical host's certificate.
resource "aws_acm_certificate" "preview" {
  count             = local.preview_enabled ? 1 : 0
  provider          = aws.us_east_1
  domain_name       = local.preview_domain
  validation_method = "DNS"

  depends_on = [aws_route53_record.caa]

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "preview_validation" {
  for_each = local.preview_enabled ? {
    for dvo in aws_acm_certificate.preview[0].domain_validation_options : dvo.domain_name => {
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

resource "aws_acm_certificate_validation" "preview" {
  count                   = local.preview_enabled ? 1 : 0
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.preview[0].arn
  validation_record_fqdns = [for r in aws_route53_record.preview_validation : r.fqdn]
}

locals {
  site_certificate_arn = var.site_certificate_arn != null ? var.site_certificate_arn : one(aws_acm_certificate_validation.site[*].certificate_arn)
}

resource "aws_route53_record" "site" {
  for_each = local.site_domain != null ? toset(["A", "AAAA"]) : toset([])
  zone_id  = local.zone_id
  name     = local.site_domain
  type     = each.value

  alias {
    name                   = aws_cloudfront_distribution.frontend.domain_name
    zone_id                = aws_cloudfront_distribution.frontend.hosted_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "preview" {
  for_each = local.preview_enabled ? toset(["A", "AAAA"]) : toset([])
  zone_id  = local.zone_id
  name     = local.preview_domain
  type     = each.value

  alias {
    name                   = aws_cloudfront_distribution.frontend_preview[0].domain_name
    zone_id                = aws_cloudfront_distribution.frontend_preview[0].hosted_zone_id
    evaluate_target_health = false
  }
}

resource "aws_route53_record" "invite" {
  for_each = local.invite_enabled ? toset(["A", "AAAA"]) : toset([])
  zone_id  = local.zone_id
  name     = local.invite_domain
  type     = each.value

  alias {
    name                   = aws_cloudfront_distribution.invite[0].domain_name
    zone_id                = aws_cloudfront_distribution.invite[0].hosted_zone_id
    evaluate_target_health = false
  }
}
