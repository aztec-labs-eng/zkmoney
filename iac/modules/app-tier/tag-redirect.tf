# The production wildcard catches unclaimed single-label hosts. Exact DNS records and CloudFront
# aliases for services take precedence. Staging's wildcard belongs to wallet previews.

resource "aws_s3_bucket" "tag_redirect_origin" {
  count  = var.enable_tag_redirect_distribution ? 1 : 0
  bucket = "${local.name_prefix}-tag-redirect-origin"
}

resource "aws_s3_bucket_public_access_block" "tag_redirect_origin" {
  count                   = var.enable_tag_redirect_distribution ? 1 : 0
  bucket                  = aws_s3_bucket.tag_redirect_origin[0].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_cloudfront_function" "tag_redirect" {
  count   = var.enable_tag_redirect_distribution ? 1 : 0
  name    = "${local.name_prefix}-tag-redirect"
  runtime = "cloudfront-js-2.0"
  publish = true
  code = templatefile("${path.module}/function/tag-redirect.js.tftpl", {
    zone = var.service_domain_zone
  })
}

data "aws_cloudfront_cache_policy" "tag_redirect_disabled" {
  count = var.enable_tag_redirect_distribution ? 1 : 0
  name  = "Managed-CachingDisabled"
}

resource "aws_cloudfront_distribution" "tag_redirect" {
  count = var.enable_tag_redirect_distribution ? 1 : 0

  depends_on = [aws_s3_bucket_public_access_block.tag_redirect_origin]

  enabled         = true
  is_ipv6_enabled = true
  comment         = "tag redirects — ${var.service_domain_zone}"
  aliases         = ["*.${var.service_domain_zone}"]
  price_class     = "PriceClass_100"

  # Every request is answered by the viewer function. The private bucket fails closed if a
  # function association is ever lost.
  origin {
    domain_name = aws_s3_bucket.tag_redirect_origin[0].bucket_regional_domain_name
    origin_id   = "tag-redirect-fallback"
  }

  default_cache_behavior {
    allowed_methods        = ["GET", "HEAD", "OPTIONS"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = "tag-redirect-fallback"
    viewer_protocol_policy = "redirect-to-https"
    cache_policy_id        = data.aws_cloudfront_cache_policy.tag_redirect_disabled[0].id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.tag_redirect[0].arn
    }
  }

  restrictions {
    geo_restriction { restriction_type = "none" }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.edge.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  lifecycle {
    precondition {
      condition     = !var.enable_web_wallet_previews
      error_message = "The tag redirect and wallet previews cannot both claim the tier wildcard."
    }
  }
}

resource "aws_route53_record" "tag_redirect" {
  for_each = var.publish_dns && var.enable_tag_redirect_distribution ? toset(["A", "AAAA"]) : toset([])

  zone_id = data.aws_route53_zone.service.zone_id
  name    = "*.${var.service_domain_zone}"
  type    = each.value

  alias {
    name                   = aws_cloudfront_distribution.tag_redirect[0].domain_name
    zone_id                = aws_cloudfront_distribution.tag_redirect[0].hosted_zone_id
    evaluate_target_health = false
  }
}
