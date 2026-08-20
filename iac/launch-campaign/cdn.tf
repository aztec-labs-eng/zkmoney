# CloudFront in front of the OG bucket: nicer URLs and edge caching for link-preview fetches.
# Cards are immutable per key (the app only generates missing objects), so the managed
# CachingOptimized policy is safe. The bucket's direct public-read stays (main.tf). The API
# serves CDN URLs automatically: api.tf sets OG_IMAGE_PUBLIC_BASE_URL on the function whenever
# the CDN is enabled. Same variable scheme as the API domain: dev/staging default on, the
# certificate (us-east-1, iac/dns) and zone are looked up, -var cdn_domain="" opts out.

locals {
  default_cdn_domains = { dev = "cdn.launch.dev.zk.money", staging = "cdn.launch.staging.zk.money" }

  cdn_domain = var.cdn_domain == "" ? null : (
    var.cdn_domain != null ? var.cdn_domain : lookup(local.default_cdn_domains, var.environment, null)
  )
}

data "aws_acm_certificate" "cdn" {
  count       = local.cdn_domain != null && var.cdn_certificate_arn == null ? 1 : 0
  provider    = aws.us_east_1
  domain      = local.cdn_domain
  statuses    = ["ISSUED"]
  most_recent = true
}

locals {
  cdn_certificate_arn = var.cdn_certificate_arn != null ? var.cdn_certificate_arn : one(data.aws_acm_certificate.cdn[*].arn)
}

resource "aws_cloudfront_origin_access_control" "og" {
  count                             = local.cdn_domain != null ? 1 : 0
  name                              = "launch-campaign-og-${var.environment}"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

data "aws_cloudfront_cache_policy" "optimized" {
  count = local.cdn_domain != null ? 1 : 0
  name  = "Managed-CachingOptimized"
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
    cache_policy_id        = data.aws_cloudfront_cache_policy.optimized[0].id
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = local.cdn_certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  lifecycle {
    precondition {
      condition     = local.cdn_certificate_arn != null
      error_message = "No us-east-1 certificate for cdn_domain: pass cdn_certificate_arn (or apply iac/dns first for dev)."
    }
  }
}

resource "aws_route53_record" "cdn" {
  for_each = local.cdn_domain != null && local.route53_zone_id != null ? toset(["A", "AAAA"]) : toset([])
  zone_id  = local.route53_zone_id
  name     = local.cdn_domain
  type     = each.value

  alias {
    name                   = aws_cloudfront_distribution.og[0].domain_name
    zone_id                = aws_cloudfront_distribution.og[0].hosted_zone_id
    evaluate_target_health = false
  }
}
