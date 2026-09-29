# The apex landing: every apex_domains host answers with one fixed document carrying the site's
# generic OG and Twitter card, and its script redirects browsers to the site. The viewer-request
# function answers every request, so CloudFront never contacts the origin it requires.
#
# CloudFront refuses an alias that another distribution holds. On prod, distributions outside this
# repository serve zk.money and www.zk.money, and the account that holds them decides how the names
# move (README). Until apex_aliases_attached, this distribution is built without them and publishes
# the TXT records CloudFront checks before it moves an alias between accounts. The apex and www DNS
# records stay in iac/accounts/prod.

locals {
  apex_domains = var.apex_domains != null ? var.apex_domains : (
    var.environment == "prod" ? ["zk.money", "www.zk.money"] : []
  )
  # The landing redirects to the site and shows its card image.
  apex_enabled = local.site_domain != null && length(local.apex_domains) > 0
}

# No CAA record (dns.tf): at the zone apex it would govern issuance for every name in the zone.
resource "aws_acm_certificate" "apex" {
  count                     = local.apex_enabled ? 1 : 0
  provider                  = aws.us_east_1
  domain_name               = local.apex_domains[0]
  subject_alternative_names = slice(local.apex_domains, 1, length(local.apex_domains))
  validation_method         = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "apex_validation" {
  for_each = local.apex_enabled ? {
    for dvo in aws_acm_certificate.apex[0].domain_validation_options : dvo.domain_name => {
      name   = dvo.resource_record_name
      type   = dvo.resource_record_type
      record = dvo.resource_record_value
    }
  } : {}

  zone_id = local.zone_id
  name    = each.value.name
  type    = each.value.type
  ttl     = 60
  records = [each.value.record]
  # A clash would be a record iac/accounts/prod owns.
  allow_overwrite = false
}

resource "aws_acm_certificate_validation" "apex" {
  count                   = local.apex_enabled ? 1 : 0
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.apex[0].arn
  validation_record_fqdns = [for r in aws_route53_record.apex_validation : r.fqdn]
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
  aliases         = var.apex_aliases_attached ? local.apex_domains : []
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
    acm_certificate_arn      = aws_acm_certificate_validation.apex[0].certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }
}

# CloudFront's cross-account ownership proof: _.<name> for a root domain, _<name> for a subdomain.
resource "aws_route53_record" "apex_move" {
  for_each = local.apex_enabled && !var.apex_aliases_attached ? toset(local.apex_domains) : toset([])
  zone_id  = local.zone_id
  name     = length(split(".", each.value)) == 2 ? "_.${each.value}" : "_${each.value}"
  type     = "TXT"
  ttl      = 300
  records  = [aws_cloudfront_distribution.apex[0].domain_name]
}
