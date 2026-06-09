# S3 + CloudFront for the zk.money stealth-receive SPA (static site).
#
# Models iac/modules/address-registry, adding the bits a payment SPA needs:
#   - SPA fallback: any path (incl. {name}.<zone>/connect#...) serves index.html;
#     the JS reads the subdomain (plan R5).
#   - a security response-headers policy: HSTS includeSubDomains + a strict CSP
#     (frame-ancestors 'none' is header-only — a <meta> can't set it) +
#     X-Frame-Options (clickjacking defense for a page that shows a payment QR).
#   - a per-path cache split: index.html uncached (TTL 0; the deploy sets
#     `Cache-Control: no-store` on the object), content-hashed /assets/* long-cached.
#
# v1 = dev tier: invoke with the existing `*.dev.zk.money` wildcard cert + a
# wildcard `*.dev.zk.money` Route53 ALIAS in the dev account. Apex/mainnet
# promotion needs the parent-account cert + record — see README.md.

resource "aws_s3_bucket" "this" {
  bucket = var.bucket_name
  tags   = var.tags
}

resource "aws_s3_bucket_public_access_block" "this" {
  bucket                  = aws_s3_bucket.this.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# OAC-only access: public traffic hits CloudFront, never the bucket directly.
resource "aws_cloudfront_origin_access_control" "this" {
  name                              = "${var.bucket_name}-oac"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_response_headers_policy" "security" {
  name = "${var.bucket_name}-security-headers"

  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 63072000
      include_subdomains         = true
      preload                    = true
      override                   = true
    }
    content_type_options {
      override = true
    }
    frame_options {
      frame_option = "DENY"
      override     = true
    }
    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = true
    }
    content_security_policy {
      override = true
      content_security_policy = join("; ", [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "connect-src 'self' ${var.gateway_origin}",
        "base-uri 'self'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ])
    }
  }

  tags = var.tags
}

resource "aws_cloudfront_distribution" "this" {
  enabled             = true
  is_ipv6_enabled     = true
  comment             = "zk.money stealth-receive SPA — ${var.bucket_name}"
  default_root_object = "index.html"
  aliases             = var.aliases
  price_class         = "PriceClass_100"
  web_acl_id          = var.web_acl_arn

  origin {
    domain_name              = aws_s3_bucket.this.bucket_regional_domain_name
    origin_id                = "s3-${aws_s3_bucket.this.id}"
    origin_access_control_id = aws_cloudfront_origin_access_control.this.id
  }

  # index.html: not cached at the edge (TTL 0). The deploy sets the object's
  # `Cache-Control: no-store` so the browser doesn't cache it either.
  default_cache_behavior {
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    target_origin_id           = "s3-${aws_s3_bucket.this.id}"
    viewer_protocol_policy     = "redirect-to-https"
    compress                   = true
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security.id

    min_ttl     = 0
    default_ttl = 0
    max_ttl     = 0

    forwarded_values {
      query_string = false
      cookies {
        forward = "none"
      }
    }
  }

  # Content-hashed build assets: immutable, long cache.
  ordered_cache_behavior {
    path_pattern               = "/assets/*"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    target_origin_id           = "s3-${aws_s3_bucket.this.id}"
    viewer_protocol_policy     = "redirect-to-https"
    compress                   = true
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security.id

    min_ttl     = 0
    default_ttl = 31536000
    max_ttl     = 31536000

    forwarded_values {
      query_string = false
      cookies {
        forward = "none"
      }
    }
  }

  # SPA fallback: serve index.html for any path so {name}.<zone>/connect#... and
  # mistyped paths all load the app (which routes off the subdomain).
  custom_error_response {
    error_code            = 404
    response_code         = 200
    response_page_path    = "/index.html"
    error_caching_min_ttl = 0
  }
  custom_error_response {
    error_code            = 403
    response_code         = 200
    response_page_path    = "/index.html"
    error_caching_min_ttl = 0
  }

  restrictions {
    geo_restriction {
      # Privacy product — Tor/VPN users are expected. Do not enable the WAF
      # AnonymousIpList rule (see README); no geo restriction here.
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = length(var.aliases) == 0
    acm_certificate_arn            = length(var.aliases) > 0 ? var.acm_certificate_arn : null
    ssl_support_method             = length(var.aliases) > 0 ? "sni-only" : null
    minimum_protocol_version       = length(var.aliases) > 0 ? "TLSv1.2_2021" : null
  }

  tags = var.tags
}

# Bucket policy: only this CloudFront distribution can read.
data "aws_iam_policy_document" "bucket" {
  statement {
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.this.arn}/*"]
    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.this.arn]
    }
  }
}

resource "aws_s3_bucket_policy" "this" {
  bucket = aws_s3_bucket.this.id
  policy = data.aws_iam_policy_document.bucket.json
}
