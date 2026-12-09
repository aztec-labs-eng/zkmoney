# CloudFront distribution fronting any HTTPS origin (ALB, API Gateway, …) — edge caching, optional
# WAF, and L7 volume absorption.

locals {
  # CloudFront forbids any query/header/cookie behavior other than "none" on a policy with all
  # TTLs at 0, so zero-TTL configs use the AWS-managed CachingDisabled policy instead — the
  # origin-request policy still forwards what we want.
  caching_disabled            = var.cache_ttl.min == 0 && var.cache_ttl.default == 0 && var.cache_ttl.max == 0
  managed_caching_disabled_id = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
}

# Defines the cache key and TTL bounds. forward_headers are NOT in the cache key on purpose — Host
# would fragment it per-origin-DNS and Authorization/Origin would defeat caching; they reach the
# origin via the origin request policy below.
resource "aws_cloudfront_cache_policy" "this" {
  count = local.caching_disabled ? 0 : 1

  name        = "${var.name}-cache"
  comment     = "Cache key + TTLs for ${var.name}"
  min_ttl     = var.cache_ttl.min
  default_ttl = var.cache_ttl.default
  max_ttl     = var.cache_ttl.max

  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_brotli = true
    enable_accept_encoding_gzip   = true

    cookies_config {
      cookie_behavior = "none"
    }

    headers_config {
      header_behavior = "none"
    }

    query_strings_config {
      query_string_behavior = var.forward_query_string ? "all" : "none"
    }
  }
}

# What CloudFront forwards to the origin beyond the cache key — forward_headers lands here so the
# origin sees Host/Authorization/Origin without fragmenting the cache.
resource "aws_cloudfront_origin_request_policy" "this" {
  name    = "${var.name}-origin-request"
  comment = "Headers/cookies/query forwarded to origin for ${var.name}"

  cookies_config {
    cookie_behavior = "none"
  }

  headers_config {
    header_behavior = length(var.forward_headers) > 0 ? "whitelist" : "none"

    dynamic "headers" {
      for_each = length(var.forward_headers) > 0 ? [1] : []
      content {
        items = var.forward_headers
      }
    }
  }

  query_strings_config {
    query_string_behavior = var.forward_query_string ? "all" : "none"
  }
}

resource "aws_cloudfront_distribution" "this" {
  enabled         = true
  is_ipv6_enabled = true
  comment         = var.comment
  aliases         = var.aliases
  price_class     = var.price_class

  origin {
    domain_name = var.origin_domain_name
    origin_id   = "origin-${var.name}"
    origin_path = var.origin_path

    custom_origin_config {
      http_port                = var.origin_http_port
      https_port               = 443
      origin_protocol_policy   = var.origin_protocol_policy
      origin_ssl_protocols     = ["TLSv1.2"]
      origin_keepalive_timeout = 60
      origin_read_timeout      = var.origin_read_timeout
    }

    dynamic "custom_header" {
      for_each = var.origin_custom_headers
      content {
        name  = custom_header.value.name
        value = custom_header.value.value
      }
    }
  }

  default_cache_behavior {
    allowed_methods        = var.allowed_methods
    cached_methods         = var.cached_methods
    target_origin_id       = "origin-${var.name}"
    viewer_protocol_policy = "redirect-to-https"
    compress               = true

    cache_policy_id          = local.caching_disabled ? local.managed_caching_disabled_id : aws_cloudfront_cache_policy.this[0].id
    origin_request_policy_id = aws_cloudfront_origin_request_policy.this.id

    dynamic "function_association" {
      for_each = var.viewer_request_function_arn == null ? [] : [var.viewer_request_function_arn]
      content {
        event_type   = "viewer-request"
        function_arn = function_association.value
      }
    }
  }

  dynamic "custom_error_response" {
    for_each = var.disable_error_caching ? toset([400, 403, 404, 405, 414, 416, 500, 501, 502, 503, 504]) : []
    content {
      error_code            = custom_error_response.value
      error_caching_min_ttl = 0
    }
  }

  restrictions {
    geo_restriction { restriction_type = "none" }
  }

  viewer_certificate {
    cloudfront_default_certificate = length(var.aliases) == 0
    acm_certificate_arn            = length(var.aliases) > 0 ? var.acm_certificate_arn : null
    ssl_support_method             = length(var.aliases) > 0 ? "sni-only" : null
    minimum_protocol_version       = length(var.aliases) > 0 ? "TLSv1.2_2021" : null
  }

  web_acl_id = var.web_acl_arn

  tags = var.tags
}
