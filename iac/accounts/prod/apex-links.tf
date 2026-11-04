# zk.money and www.zk.money: a distribution answered entirely by its viewer-request function, which
# redirects short links to the wallet's pages and everything else to the wallet's root. The origin
# is a placeholder no request reaches. function/apex-links.test.mjs exercises the function.
locals {
  apex_hosts = [var.domain_name, "www.${var.domain_name}"]
}

resource "aws_cloudfront_function" "apex_links" {
  name    = "zk-money-apex-links"
  runtime = "cloudfront-js-2.0"
  comment = "zk.money apex: short links to the wallet's pages, the rest to its root"
  publish = true
  code    = file("${path.module}/function/apex-links.js")
}

resource "aws_acm_certificate" "apex" {
  provider                  = aws.us_east_1
  domain_name               = var.domain_name
  subject_alternative_names = ["www.${var.domain_name}"]
  validation_method         = "DNS"

  lifecycle { create_before_destroy = true }
}

# The apex's validation record is the one the prod tier's *.zk.money certificate already publishes
# (iac/modules/app-tier/dns.tf), so only www's is created here.
resource "aws_route53_record" "apex_cert_validation" {
  for_each = {
    for dvo in aws_acm_certificate.apex.domain_validation_options :
    dvo.domain_name => dvo if dvo.domain_name != var.domain_name
  }

  zone_id = aws_route53_zone.zk_money.zone_id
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
  comment         = "zk.money + www: short links and everything else to the wallet"
  # The names move here from the management account's distributions with `aws cloudfront
  # associate-alias`; claiming them before that fails on the conflict.
  aliases = var.apex_aliases_moved ? local.apex_hosts : []

  origin {
    origin_id   = "placeholder"
    domain_name = "wallet.${var.domain_name}"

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
