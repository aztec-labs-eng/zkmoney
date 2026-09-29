# The apex landing: every apex_domains host answers with one fixed document carrying the site's
# generic OG and Twitter card, and its script redirects browsers to the site. The viewer-request
# function answers every request, so CloudFront never contacts the origin it requires.
#
# CloudFront refuses an alias that another distribution holds. A held name (apex_held_domains) is
# left off this distribution and moves in through CloudFront's alias operations, one name at a time
# (README). Terraform sets the aliases only when it creates the distribution, so configuration never
# adds or removes a name afterwards; an update still sends the aliases read at plan time, so a plan
# must not be applied across a move. The apex and www DNS records stay in iac/accounts/prod.

locals {
  apex_domains = var.apex_domains != null ? var.apex_domains : (
    var.environment == "prod" ? ["zk.money", "www.zk.money"] : []
  )
  apex_held_domains = var.apex_held_domains != null ? var.apex_held_domains : (
    var.environment == "prod" ? local.apex_domains : []
  )
  # On staging and prod the app tier (iac/modules/app-tier/dns.tf) issues *.<zone> in this account,
  # and ACM gives *.<zone> and <zone> the same validation record, which that root writes.
  apex_shared_validation_domains = var.apex_shared_validation_domains != null ? var.apex_shared_validation_domains : [
    for d in local.apex_domains : d if contains(["staging", "prod"], var.environment) && d == local.zone_names[var.environment]
  ]
  # The landing redirects to the site and shows its card image.
  apex_enabled = local.site_domain != null && length(local.apex_domains) > 0
  apex_zone    = local.zone_names[var.environment]

  # CloudFront's cross-account ownership proof: _.<name> for a root domain, _<name> for a subdomain.
  apex_move_records = {
    for d in local.apex_held_domains : d => length(split(".", d)) == 2 ? "_.${d}" : "_${d}"
  }

  issue_apex_certificate = local.apex_enabled && var.apex_certificate_arn == null
  apex_certificate_arn = var.apex_certificate_arn != null ? var.apex_certificate_arn : one(
    aws_acm_certificate_validation.apex[*].certificate_arn
  )
}

# No CAA record (dns.tf): at the zone apex it would govern issuance for every name in the zone.
resource "aws_acm_certificate" "apex" {
  count                     = local.issue_apex_certificate ? 1 : 0
  provider                  = aws.us_east_1
  domain_name               = local.apex_domains[0]
  subject_alternative_names = slice(local.apex_domains, 1, length(local.apex_domains))
  validation_method         = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

# Another root's record is never written here, so destroying this root cannot remove it.
resource "aws_route53_record" "apex_validation" {
  for_each = local.issue_apex_certificate ? {
    for dvo in aws_acm_certificate.apex[0].domain_validation_options : dvo.domain_name => {
      name   = dvo.resource_record_name
      type   = dvo.resource_record_type
      record = dvo.resource_record_value
    } if !contains(local.apex_shared_validation_domains, dvo.domain_name)
  } : {}

  zone_id = local.zone_id
  name    = each.value.name
  type    = each.value.type
  ttl     = 60
  records = [each.value.record]
  # A clash is a record another root owns: list its name in apex_shared_validation_domains.
  allow_overwrite = false
}

resource "aws_acm_certificate_validation" "apex" {
  count           = local.issue_apex_certificate ? 1 : 0
  provider        = aws.us_east_1
  certificate_arn = aws_acm_certificate.apex[0].arn
  # Every name's record, shared ones included: the provider rejects a list that misses one.
  validation_record_fqdns = [for dvo in aws_acm_certificate.apex[0].domain_validation_options : dvo.resource_record_name]

  depends_on = [aws_route53_record.apex_validation]
}

resource "aws_cloudfront_function" "apex_viewer_request" {
  count   = local.apex_enabled ? 1 : 0
  name    = "${local.frontend_name}-apex-viewer-request"
  runtime = "cloudfront-js-2.0"
  publish = true
  code = templatefile("${path.module}/function/apex-viewer-request.js.tftpl", {
    canonical_host = local.apex_domains[0]
    site_host      = local.site_domain
  })
}

resource "aws_cloudfront_distribution" "apex" {
  count = local.apex_enabled ? 1 : 0

  web_acl_id      = module.waf.web_acl_arn
  enabled         = true
  is_ipv6_enabled = true
  http_version    = "http2and3"
  comment         = "launch-campaign apex landing (${var.environment})"
  aliases         = [for d in local.apex_domains : d if !contains(local.apex_held_domains, d)]
  price_class     = "PriceClass_100"

  origin {
    domain_name = local.site_domain
    origin_id   = "campaign-site"

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }
  }

  default_cache_behavior {
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = "campaign-site"
    viewer_protocol_policy = "redirect-to-https"
    compress               = true
    cache_policy_id        = data.aws_cloudfront_cache_policy.disabled.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.apex_viewer_request[0].arn
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = local.apex_certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  lifecycle {
    # A moved name is attached outside Terraform; configuration must never detach it.
    ignore_changes = [aliases]

    precondition {
      condition     = alltrue([for d in local.apex_domains : d == local.apex_zone || endswith(d, ".${local.apex_zone}")])
      error_message = "Every apex_domains name must be inside the ${local.apex_zone} zone."
    }
    precondition {
      condition     = alltrue([for d in local.apex_held_domains : contains(local.apex_domains, d)])
      error_message = "apex_held_domains must be a subset of apex_domains."
    }
    precondition {
      condition     = alltrue([for d in local.apex_shared_validation_domains : contains(local.apex_domains, d)])
      error_message = "apex_shared_validation_domains must be a subset of apex_domains."
    }
    precondition {
      condition     = alltrue([for name in values(local.apex_move_records) : endswith(name, ".${local.apex_zone}")])
      error_message = "A held name's ownership record (_.<root domain> or _<name>) must be inside the ${local.apex_zone} zone, where this root writes records, so a delegated zone's own apex cannot be held."
    }
  }
}

resource "aws_route53_record" "apex_move" {
  for_each = local.apex_enabled ? local.apex_move_records : {}
  zone_id  = local.zone_id
  name     = each.value
  type     = "TXT"
  ttl      = 300
  records  = [aws_cloudfront_distribution.apex[0].domain_name]
}
