# Prod-backed preview host: wallet-pr-<n> → previews/<handle>/ + /svc/* on the tier's svc-proxy,
# with the campaign preview under /launch (docs/campaign/same-origin.md): /launch/api/*,
# /launch/invite/* on the prod campaign API, the rest from the same prefix. Every host stays behind
# the preview-basic-auth key; per-path response headers come from the viewer-response function.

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

resource "aws_s3_bucket_lifecycle_configuration" "this" {
  bucket = aws_s3_bucket.this.id

  # Every prefix in this bucket is a preview.
  rule {
    id     = "expire-previews"
    status = "Enabled"
    filter {}
    expiration { days = 14 }
  }
}

resource "aws_cloudfront_origin_access_control" "this" {
  name                              = "${var.bucket_name}-oac"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# Written out-of-band: "preview-basic-auth" (503 everywhere without it) and "origin-secret" (the prod
# campaign API's CAMPAIGN_PREVIEW_ORIGIN_SECRET; 503 on /launch/api/* and /launch/invite/* without it).
resource "aws_cloudfront_key_value_store" "auth" {
  name    = "${var.bucket_name}-auth"
  comment = "preview-basic-auth + origin-secret for ${var.bucket_name}"
}

resource "aws_cloudfront_function" "viewer_request" {
  name                         = "${var.bucket_name}-viewer-request"
  runtime                      = "cloudfront-js-2.0"
  publish                      = true
  code                         = file("${path.module}/function/viewer-request.js")
  key_value_store_associations = [aws_cloudfront_key_value_store.auth.arn]
}

resource "aws_cloudfront_function" "viewer_response" {
  name    = "${var.bucket_name}-viewer-response"
  runtime = "cloudfront-js-2.0"
  publish = true
  code = templatefile("${path.module}/function/viewer-response.js", {
    host_zone = trimprefix(var.wildcard_alias, "*.")
  })
}

data "aws_cloudfront_cache_policy" "optimized" {
  name = "Managed-CachingOptimized"
}

data "aws_cloudfront_cache_policy" "disabled" {
  name = "Managed-CachingDisabled"
}

data "aws_cloudfront_origin_request_policy" "all_viewer_except_host" {
  name = "Managed-AllViewerExceptHostHeader"
}

locals {
  s3_origin_id           = "s3-${aws_s3_bucket.this.id}"
  proxy_origin_id        = "svc-proxy"
  campaign_api_origin_id = "campaign-api"
}

resource "aws_cloudfront_distribution" "this" {
  enabled             = true
  is_ipv6_enabled     = true
  comment             = "web wallet prod-backed previews — ${var.bucket_name}"
  aliases             = [var.wildcard_alias]
  price_class         = "PriceClass_100"
  default_root_object = "index.html"
  web_acl_id          = var.web_acl_arn

  origin {
    domain_name              = aws_s3_bucket.this.bucket_regional_domain_name
    origin_id                = local.s3_origin_id
    origin_access_control_id = aws_cloudfront_origin_access_control.this.id
  }

  origin {
    domain_name = var.svc_proxy_origin_domain
    origin_id   = local.proxy_origin_id

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }

    custom_header {
      name  = "x-origin-verify"
      value = var.svc_proxy_origin_verify
    }
  }

  # Same shape as iac/launch-campaign/frontend.tf's API origin; the stamp is added by the viewer function.
  origin {
    domain_name = var.campaign_api_origin_domain
    origin_id   = local.campaign_api_origin_id

    custom_origin_config {
      http_port                = 80
      https_port               = 443
      origin_protocol_policy   = "https-only"
      origin_ssl_protocols     = ["TLSv1.2"]
      origin_keepalive_timeout = 5
      origin_read_timeout      = 30
    }
  }

  # Both apps' static files: the viewer function picks the prefix by host and the campaign's subtree by path.
  default_cache_behavior {
    allowed_methods        = ["GET", "HEAD", "OPTIONS"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = local.s3_origin_id
    viewer_protocol_policy = "redirect-to-https"
    compress               = true

    cache_policy_id = data.aws_cloudfront_cache_policy.optimized.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.viewer_request.arn
    }
    function_association {
      event_type   = "viewer-response"
      function_arn = aws_cloudfront_function.viewer_response.arn
    }
  }

  ordered_cache_behavior {
    path_pattern           = "/svc/*"
    allowed_methods        = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = local.proxy_origin_id
    viewer_protocol_policy = "redirect-to-https"
    compress               = true

    cache_policy_id          = data.aws_cloudfront_cache_policy.disabled.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.all_viewer_except_host.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.viewer_request.arn
    }
    function_association {
      event_type   = "viewer-response"
      function_arn = aws_cloudfront_function.viewer_response.arn
    }
  }

  # The campaign API; the viewer function strips /launch and stamps the request.
  dynamic "ordered_cache_behavior" {
    for_each = ["/launch/api/*", "/launch/invite/*"]
    content {
      path_pattern           = ordered_cache_behavior.value
      allowed_methods        = ordered_cache_behavior.value == "/launch/api/*" ? ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"] : ["GET", "HEAD", "OPTIONS"]
      cached_methods         = ["GET", "HEAD"]
      target_origin_id       = local.campaign_api_origin_id
      viewer_protocol_policy = "redirect-to-https"
      compress               = true

      cache_policy_id          = data.aws_cloudfront_cache_policy.disabled.id
      origin_request_policy_id = data.aws_cloudfront_origin_request_policy.all_viewer_except_host.id

      function_association {
        event_type   = "viewer-request"
        function_arn = aws_cloudfront_function.viewer_request.arn
      }
      function_association {
        event_type   = "viewer-response"
        function_arn = aws_cloudfront_function.viewer_response.arn
      }
    }
  }

  restrictions {
    geo_restriction { restriction_type = "none" }
  }

  viewer_certificate {
    acm_certificate_arn      = var.acm_certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }

  tags = var.tags
}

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

  statement {
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.this.arn]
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
