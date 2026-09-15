# CloudFront in front of the OG bucket: nicer URLs and edge caching for link-preview fetches.
# Cards are immutable per key (the app only generates missing objects), so the managed
# CachingOptimized policy is safe. The bucket's direct public-read stays (main.tf). The API
# serves CDN URLs automatically: api.tf sets OG_IMAGE_PUBLIC_BASE_URL on the function whenever
# the CDN is enabled. Same variable scheme as the API domain: every environment defaults on, -var
# cdn_domain="" opts out; the us-east-1 certificate lives in dns.tf.

locals {
  # Prod is the same name without the environment segment: its zone is the zk.money apex.
  default_cdn_domains = {
    dev     = "cdn.launch.dev.zk.money"
    staging = "cdn.launch.staging.zk.money"
    prod    = "cdn.launch.zk.money"
  }

  cdn_domain = var.cdn_domain == "" ? null : (
    var.cdn_domain != null ? var.cdn_domain : lookup(local.default_cdn_domains, var.environment, null)
  )
}

resource "aws_cloudfront_origin_access_control" "og" {
  count                             = local.cdn_domain != null ? 1 : 0
  name                              = "launch-campaign-og-${var.environment}"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# Shared with the front end's hashed assets (frontend.tf).
data "aws_cloudfront_cache_policy" "optimized" {
  name = "Managed-CachingOptimized"
}

resource "aws_cloudfront_distribution" "og" {
  count = local.cdn_domain != null ? 1 : 0

  enabled         = true
  comment         = "launch-campaign OG cards (${var.environment})"
  aliases         = [local.cdn_domain]
  is_ipv6_enabled = true
  http_version    = "http2and3"
  # Link-preview crawlers are NA/EU-centric; bump if that changes.
  price_class = "PriceClass_100"

  origin {
    origin_id                = "og-bucket"
    domain_name              = aws_s3_bucket.og_images.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.og[0].id
  }

  default_cache_behavior {
    target_origin_id       = "og-bucket"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    viewer_protocol_policy = "redirect-to-https"
    compress               = true
    cache_policy_id        = data.aws_cloudfront_cache_policy.optimized.id
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.cdn[0].certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }
}

resource "aws_route53_record" "cdn" {
  for_each = local.cdn_domain != null ? toset(["A", "AAAA"]) : toset([])
  zone_id  = local.zone_id
  name     = local.cdn_domain
  type     = each.value

  alias {
    name                   = aws_cloudfront_distribution.og[0].domain_name
    zone_id                = aws_cloudfront_distribution.og[0].hosted_zone_id
    evaluate_target_health = false
  }
}
