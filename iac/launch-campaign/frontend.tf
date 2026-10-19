# The AWS host for the campaign's static front end (packages/launch-campaign-web). /api/* and
# /invite/* proxy to the API on the same origin, so cookies and sessions work without CORS;
# everything else is the Vite bundle in a private bucket behind Origin Access Control. The bundle
# is published separately from Terraform.

locals {
  frontend_name       = "launch-campaign-frontend-${var.environment}"
  basic_auth_required = coalesce(var.basic_auth_required, false)
  # Region in the name for the same reason as the OG bucket (main.tf).
  frontend_bucket_name = "zkmoney-launch-campaign-frontend-${var.environment}-${local.region}"
  frontend_origin_id   = "frontend-s3"
  api_origin_id        = "campaign-api"
  # The API's custom domain when it has one, else its execute-api endpoint; either way CloudFront
  # sets Host to it (AllViewerExceptHostHeader), which API Gateway requires.
  api_origin_domain = local.api_domain != null ? local.api_domain : trimprefix(aws_apigatewayv2_api.api.api_endpoint, "https://")
  site_host         = local.site_domain != null ? local.site_domain : aws_cloudfront_distribution.frontend.domain_name
  campaign_closed   = lookup(var.campaign_closed, var.environment, false)
  # /api/* keeps the site function in every state: the wallet still calls the campaign API.
  site_page_function_arn = local.campaign_closed ? aws_cloudfront_function.closed_redirect[0].arn : aws_cloudfront_function.frontend_viewer_request.arn
}

resource "aws_s3_bucket" "frontend" {
  bucket = local.frontend_bucket_name
}

resource "aws_s3_bucket_ownership_controls" "frontend" {
  bucket = aws_s3_bucket.frontend.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_public_access_block" "frontend" {
  bucket = aws_s3_bucket.frontend.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# Rollback restores the previous index.html version. Hashed assets are never deleted during a
# release, so an older index keeps resolving while edge caches expire.
resource "aws_s3_bucket_versioning" "frontend" {
  bucket = aws_s3_bucket.frontend.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "frontend" {
  bucket = aws_s3_bucket.frontend.id

  rule {
    id     = "expire-noncurrent"
    status = "Enabled"
    filter {}

    noncurrent_version_expiration {
      noncurrent_days = 30
    }
  }


  # PR bundles are disposable. The close-time workflow removes them promptly; this catches failed
  # cleanup runs and abandoned prefixes without touching the canonical bundle at the bucket root.
  rule {
    id     = "expire-previews"
    status = "Enabled"

    filter {
      prefix = "previews/"
    }

    expiration {
      days = 14
    }
  }
}

resource "aws_cloudfront_origin_access_control" "frontend" {
  name                              = "${local.frontend_name}-oac"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

data "aws_iam_policy_document" "frontend_bucket" {
  statement {
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.frontend.arn}/*"]

    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values = concat(
        [aws_cloudfront_distribution.frontend.arn],
        local.preview_enabled ? [aws_cloudfront_distribution.frontend_preview[0].arn] : [],
      )
    }
  }

  # Lets S3 answer a missing asset with 404 instead of an opaque 403.
  statement {
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.frontend.arn]

    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values = concat(
        [aws_cloudfront_distribution.frontend.arn],
        local.preview_enabled ? [aws_cloudfront_distribution.frontend_preview[0].arn] : [],
      )
    }
  }
}

resource "aws_s3_bucket_policy" "frontend" {
  bucket = aws_s3_bucket.frontend.id
  policy = data.aws_iam_policy_document.frontend_bucket.json
}

# Holds the two edge secrets, written out-of-band so neither enters TF state (README): basic-auth
# (the curtain's expected Authorization value) and origin-secret (CAMPAIGN_ORIGIN_SECRET).
resource "aws_cloudfront_key_value_store" "frontend_auth" {
  name    = "${local.frontend_name}-auth"
  comment = "Edge secrets for ${local.frontend_name}"
}

# The counterpart of middleware.ts on Vercel; tests/cloudfront-function.test.ts in the web package
# drives the template against the shared basic-auth and origin-trust rules.
resource "aws_cloudfront_function" "frontend_viewer_request" {
  name    = "${local.frontend_name}-viewer-request"
  runtime = "cloudfront-js-2.0"
  publish = true
  code = templatefile("${path.module}/function/viewer-request.js.tftpl", {
    mode                = "site"
    basic_auth_required = local.basic_auth_required
    site_host           = local.site_domain != null ? local.site_domain : ""
    invite_host         = ""
    preview_host_suffix = ""
  })
  key_value_store_associations = [aws_cloudfront_key_value_store.frontend_auth.arn]
}

resource "aws_cloudfront_function" "frontend_preview_viewer_request" {
  count   = local.preview_enabled ? 1 : 0
  name    = "${local.frontend_name}-preview-viewer-request"
  runtime = "cloudfront-js-2.0"
  publish = true
  code = templatefile("${path.module}/function/viewer-request.js.tftpl", {
    mode                = "preview"
    basic_auth_required = local.basic_auth_required
    site_host           = ""
    invite_host         = ""
    preview_host_suffix = local.preview_host_zone
  })
  key_value_store_associations = [aws_cloudfront_key_value_store.frontend_auth.arn]
}

# Issues the cookie that remembers a basic-auth login (function/viewer-response.js). Pages and
# invite links arrive through the default behaviors, so those are the only ones associated.
resource "aws_cloudfront_function" "frontend_viewer_response" {
  name    = "${local.frontend_name}-viewer-response"
  runtime = "cloudfront-js-2.0"
  publish = true
  code    = file("${path.module}/function/viewer-response.js")
}

resource "aws_cloudfront_function" "closed_redirect" {
  count   = local.campaign_closed ? 1 : 0
  name    = "${local.frontend_name}-closed-redirect"
  runtime = "cloudfront-js-2.0"
  publish = true
  code = templatefile("${path.module}/function/closed-redirect.js.tftpl", {
    wallet_url = "https://wallet.${local.zone_names[var.environment]}"
  })
}

data "aws_cloudfront_cache_policy" "disabled" {
  name = "Managed-CachingDisabled"
}

# Every viewer header except Host (API Gateway needs its own), all cookies and query strings, plus
# CloudFront's viewer-location headers, which the API reads for invite geo attribution.
data "aws_cloudfront_origin_request_policy" "api" {
  name = "Managed-AllViewerExceptHostHeader"
}

# The HTML surface (index.html, og.png, push-sw.js). Uploads carry their own Cache-Control (README);
# an object that arrives without one is stale for at most a minute, not CloudFront's default day.
resource "aws_cloudfront_cache_policy" "frontend_html" {
  name        = "${local.frontend_name}-html"
  comment     = "Campaign HTML surface: short default TTL, origin Cache-Control wins"
  min_ttl     = 0
  default_ttl = 60
  max_ttl     = 31536000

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
      query_string_behavior = "none"
    }
  }
}

resource "aws_cloudfront_distribution" "frontend" {
  web_acl_id          = module.waf.web_acl_arn
  enabled             = true
  is_ipv6_enabled     = true
  http_version        = "http2and3"
  comment             = "Parallel launch-campaign frontend (${var.environment})"
  aliases             = concat(local.site_domain == null ? [] : [local.site_domain], var.site_aliases)
  default_root_object = "index.html"
  # Campaign traffic is NA/EU-centric, like the OG CDN; bump if that changes.
  price_class = "PriceClass_100"

  # No custom_error_response SPA fallback: missing assets must remain 404s. Extensionless frontend
  # navigation is rewritten by the viewer-request function without swallowing API errors.
  origin {
    domain_name              = aws_s3_bucket.frontend.bucket_regional_domain_name
    origin_id                = local.frontend_origin_id
    origin_access_control_id = aws_cloudfront_origin_access_control.frontend.id
  }

  origin {
    domain_name = local.api_origin_domain
    origin_id   = local.api_origin_id

    custom_origin_config {
      http_port                = 80
      https_port               = 443
      origin_protocol_policy   = "https-only"
      origin_ssl_protocols     = ["TLSv1.2"]
      origin_keepalive_timeout = 5
      # Over API Gateway's 29s integration ceiling (api.tf).
      origin_read_timeout = 30
    }
  }

  default_cache_behavior {
    allowed_methods        = ["GET", "HEAD", "OPTIONS"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = local.frontend_origin_id
    viewer_protocol_policy = "redirect-to-https"
    compress               = true
    cache_policy_id        = aws_cloudfront_cache_policy.frontend_html.id

    function_association {
      event_type   = "viewer-request"
      function_arn = local.site_page_function_arn
    }

    function_association {
      event_type   = "viewer-response"
      function_arn = aws_cloudfront_function.frontend_viewer_response.arn
    }
  }

  ordered_cache_behavior {
    path_pattern           = "/assets/*"
    allowed_methods        = ["GET", "HEAD", "OPTIONS"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = local.frontend_origin_id
    viewer_protocol_policy = "redirect-to-https"
    compress               = true
    cache_policy_id        = data.aws_cloudfront_cache_policy.optimized.id

    function_association {
      event_type   = "viewer-request"
      function_arn = local.site_page_function_arn
    }
  }

  ordered_cache_behavior {
    path_pattern             = "/api/*"
    allowed_methods          = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods           = ["GET", "HEAD"]
    target_origin_id         = local.api_origin_id
    viewer_protocol_policy   = "redirect-to-https"
    compress                 = true
    cache_policy_id          = data.aws_cloudfront_cache_policy.disabled.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.api.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.frontend_viewer_request.arn
    }
  }

  ordered_cache_behavior {
    path_pattern             = "/invite/*"
    allowed_methods          = ["GET", "HEAD", "OPTIONS"]
    cached_methods           = ["GET", "HEAD"]
    target_origin_id         = local.api_origin_id
    viewer_protocol_policy   = "redirect-to-https"
    compress                 = true
    cache_policy_id          = data.aws_cloudfront_cache_policy.disabled.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.api.id

    function_association {
      event_type   = "viewer-request"
      function_arn = local.site_page_function_arn
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = local.site_certificate_arn == null
    acm_certificate_arn            = local.site_certificate_arn
    ssl_support_method             = local.site_certificate_arn != null ? "sni-only" : null
    minimum_protocol_version       = local.site_certificate_arn != null ? "TLSv1.2_2021" : null
  }

  lifecycle {
    precondition {
      condition     = !(var.invite_domain != null && var.invite_domain != "" && local.site_domain == null)
      error_message = "invite_domain needs site_domain: the invite host shares the site certificate."
    }
    precondition {
      condition     = length(var.site_aliases) == 0 || local.site_certificate_arn != null
      error_message = "site_aliases need a certificate: set site_domain (issued here) or site_certificate_arn."
    }
  }
}

# One staging-only distribution serves every PR hostname. The viewer-request function maps
# pr-<number>.<preview zone> to previews/pr-<number>/ in the same private bucket, while /api/* and
# /invite/* use staging's already-deployed API. No per-PR Terraform or CloudFront update is needed.
resource "aws_cloudfront_distribution" "frontend_preview" {
  count = local.preview_enabled ? 1 : 0

  web_acl_id          = module.waf.web_acl_arn
  enabled             = true
  is_ipv6_enabled     = true
  http_version        = "http2and3"
  comment             = "Launch-campaign PR previews (${var.environment})"
  aliases             = [local.preview_domain]
  default_root_object = "index.html"
  price_class         = "PriceClass_100"

  origin {
    domain_name              = aws_s3_bucket.frontend.bucket_regional_domain_name
    origin_id                = local.frontend_origin_id
    origin_access_control_id = aws_cloudfront_origin_access_control.frontend.id
  }

  origin {
    domain_name = local.api_origin_domain
    origin_id   = local.api_origin_id

    custom_origin_config {
      http_port                = 80
      https_port               = 443
      origin_protocol_policy   = "https-only"
      origin_ssl_protocols     = ["TLSv1.2"]
      origin_keepalive_timeout = 5
      origin_read_timeout      = 30
    }
  }

  default_cache_behavior {
    allowed_methods        = ["GET", "HEAD", "OPTIONS"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = local.frontend_origin_id
    viewer_protocol_policy = "redirect-to-https"
    compress               = true
    cache_policy_id        = aws_cloudfront_cache_policy.frontend_html.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.frontend_preview_viewer_request[0].arn
    }

    function_association {
      event_type   = "viewer-response"
      function_arn = aws_cloudfront_function.frontend_viewer_response.arn
    }
  }

  ordered_cache_behavior {
    path_pattern           = "/assets/*"
    allowed_methods        = ["GET", "HEAD", "OPTIONS"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = local.frontend_origin_id
    viewer_protocol_policy = "redirect-to-https"
    compress               = true
    cache_policy_id        = data.aws_cloudfront_cache_policy.optimized.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.frontend_preview_viewer_request[0].arn
    }
  }

  ordered_cache_behavior {
    path_pattern             = "/api/*"
    allowed_methods          = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods           = ["GET", "HEAD"]
    target_origin_id         = local.api_origin_id
    viewer_protocol_policy   = "redirect-to-https"
    compress                 = true
    cache_policy_id          = data.aws_cloudfront_cache_policy.disabled.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.api.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.frontend_preview_viewer_request[0].arn
    }
  }

  ordered_cache_behavior {
    path_pattern             = "/invite/*"
    allowed_methods          = ["GET", "HEAD", "OPTIONS"]
    cached_methods           = ["GET", "HEAD"]
    target_origin_id         = local.api_origin_id
    viewer_protocol_policy   = "redirect-to-https"
    compress                 = true
    cache_policy_id          = data.aws_cloudfront_cache_policy.disabled.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.api.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.frontend_preview_viewer_request[0].arn
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.preview[0].certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }
}

# The facts bus, campaign flavor of iac/zkmoney-app/ssm-facts.tf: what publish-frontend.ts needs to
# know, resolved from SSM by CI and operators alike instead of being fed in by hand. Non-secret.
locals {
  frontend_facts = {
    "frontend/bucket"                  = aws_s3_bucket.frontend.id
    "frontend/distribution-id"         = aws_cloudfront_distribution.frontend.id
    "frontend/site-url"                = "https://${local.site_host}"
    "frontend/invite-distribution-id"  = local.invite_enabled ? aws_cloudfront_distribution.invite[0].id : "NONE"
    "frontend/preview-distribution-id" = local.preview_enabled ? aws_cloudfront_distribution.frontend_preview[0].id : "NONE"
    "frontend/preview-host-zone"       = local.preview_enabled ? local.preview_host_zone : "NONE"
  }
}

resource "aws_ssm_parameter" "frontend_fact" {
  for_each = local.frontend_facts

  name  = "/launch-campaign/${var.environment}/facts/${each.key}"
  type  = "String"
  value = each.value
}
