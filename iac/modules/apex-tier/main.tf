# A zone apex (plus any sibling hosts) on one distribution answered by its viewer-request
# function: short links redirect to the wallet's pages, everything else to the wallet's root.
# The origin is a placeholder no request reaches. function/apex-links.test.mjs exercises the function.

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source                = "hashicorp/aws"
      version               = "~> 6.0"
      configuration_aliases = [aws.us_east_1]
    }
  }
}

locals {
  apex = var.hosts[0]
}

resource "aws_cloudfront_function" "apex_links" {
  name    = "${replace(local.apex, ".", "-")}-apex-links"
  runtime = "cloudfront-js-2.0"
  comment = "${local.apex} apex: short links to the wallet's pages, the rest to its root"
  publish = true
  code    = file("${path.module}/function/apex-links.js")
}

resource "aws_acm_certificate" "apex" {
  provider                  = aws.us_east_1
  domain_name               = local.apex
  subject_alternative_names = slice(var.hosts, 1, length(var.hosts))
  validation_method         = "DNS"

  lifecycle { create_before_destroy = true }
}

resource "aws_route53_record" "apex_cert_validation" {
  for_each = {
    for dvo in aws_acm_certificate.apex.domain_validation_options :
    dvo.domain_name => dvo if !contains(var.skip_validation_names, dvo.domain_name)
  }

  zone_id = var.zone_id
  name    = each.value.resource_record_name
  type    = each.value.resource_record_type
  records = [each.value.resource_record_value]
  ttl     = 60
}

resource "aws_acm_certificate_validation" "apex" {
  provider        = aws.us_east_1
  certificate_arn = aws_acm_certificate.apex.arn
  depends_on      = [aws_route53_record.apex_cert_validation]
}

resource "aws_cloudfront_distribution" "apex" {
  enabled         = true
  is_ipv6_enabled = true
  http_version    = "http2and3"
  price_class     = "PriceClass_100"
  comment         = var.comment
  aliases         = var.hosts_live ? var.hosts : []

  origin {
    origin_id   = "placeholder"
    domain_name = var.wallet_host

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }
  }

  default_cache_behavior {
    target_origin_id       = "placeholder"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods         = ["GET", "HEAD"]
    cache_policy_id        = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" # Managed-CachingDisabled

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.apex_links.arn
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.apex.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }
}

# Alias records, not CNAMEs: the apex can't CNAME. Off until the hosts are on this distribution.
resource "aws_route53_record" "apex" {
  for_each = var.hosts_live ? toset(flatten([for h in var.hosts : ["${h}/A", "${h}/AAAA"]])) : toset([])

  zone_id = var.zone_id
  name    = split("/", each.key)[0]
  type    = split("/", each.key)[1]

  alias {
    name                   = aws_cloudfront_distribution.apex.domain_name
    zone_id                = aws_cloudfront_distribution.apex.hosted_zone_id
    evaluate_target_health = false
  }
}
