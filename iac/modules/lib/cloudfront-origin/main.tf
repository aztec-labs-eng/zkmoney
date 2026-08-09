# CloudFront distribution fronting any HTTPS origin (ALB, API Gateway HTTP API,
# or anything else that speaks HTTPS).
#
# Use case: services with cacheable responses (ens-gateway CCIP-Read,
# paylink-storage GET) or global-client latency concerns. Adds edge caching,
# optional WAF, and absorbs L7 volume that would otherwise hit the origin
# directly.

locals {
  # All-zero TTLs mean "don't cache anything." CloudFront forbids any
  # query/header/cookie behavior other than "none" on a policy with all
  # TTLs at 0 — so we can't honor `forward_query_string=true` AND zero
  # TTLs through a custom policy. Use the AWS-managed CachingDisabled
  # policy in that case; the separate origin-request policy still
  # forwards what we want to origin.
  caching_disabled            = var.cache_ttl.min == 0 && var.cache_ttl.default == 0 && var.cache_ttl.max == 0
  managed_caching_disabled_id = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
}

# Cache policy — defines the *cache key* shape (what makes two requests count
# as "the same" for cache lookup) and TTL bounds. Headers listed in
# `forward_headers` are NOT included here on purpose: putting Host in the cache
# key would fragment the cache per-origin-DNS even though the same logical
# response is served, and Authorization/Origin in the cache key would defeat
# caching for any client that varies them. Those headers reach the origin via
# the origin request policy below.
#
# Skipped when caching is fully disabled (see local.caching_disabled).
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

# Origin request policy — defines what CloudFront forwards to the origin in
# addition to the cache key inputs. `forward_headers` lands here so e.g. the
# ALB listener rule's host_headers match on the public hostname (Host
# forwarding) and the origin can still see Authorization/Origin without those
# headers fragmenting the cache.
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
