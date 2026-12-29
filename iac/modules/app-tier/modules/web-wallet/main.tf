# S3 + CloudFront hosts for the built web wallet, populated by the publish script
# (deployctl web deploy), NOT by Terraform. The serving contract — COOP/COEP, SPA rewrite for
# extension-less paths only, same-origin /svc/* proxying, no CSP — is specified in
# iac/docs/web-wallet-hosting.md ("Serving contract"); the desktop launcher's local server is the parity
# implementation.
#
# The /svc/* proxy is GENERIC: its route table and any injected header values live in SSM under
# the tier's web-wallet/ bundle (iac/secrets/manifest.json, seeded by iac/scripts/seed-secrets.sh)
# — Terraform knows nothing about the upstreams. The Lambda ships as the stub zip; the publish
# script's update-function-code owns the real code.

# ─── Bucket ──────────────────────────────────────────────────────────────────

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

# Versioning is the rollback path: restore the previous index.html, link.html, request.html, split.html and
# pay.html (they pin the previous hashed assets, which the publish never deletes) + invalidate.
resource "aws_s3_bucket_versioning" "this" {
  bucket = aws_s3_bucket.this.id
  versioning_configuration { status = "Enabled" }
}

resource "aws_s3_bucket_lifecycle_configuration" "this" {
  bucket = aws_s3_bucket.this.id

  rule {
    id     = "expire-noncurrent"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration { noncurrent_days = 30 }
  }

  # PR previews are disposable: the daily cleanup workflow deletes them after three idle days, this catches strays.
  rule {
    id     = "expire-previews"
    status = "Enabled"
    filter { prefix = "previews/" }
    expiration { days = 14 }
  }
}

resource "aws_cloudfront_origin_access_control" "this" {
  name                              = "${var.bucket_name}-oac"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# ─── Viewer-request function: basic auth + SPA rewrite ───────────────────────

# Credential lives in the KeyValueStore (key "basic-auth", value "Basic <base64(user:pass)>"),
# written out-of-band via `aws cloudfront-keyvaluestore update-keys` — never in tfstate or the
# committed function code. A missing key fails closed while basic_auth_required is true. Public
# launch changes that explicit setting first, then removes the obsolete key. Preview hosts share it.
resource "aws_cloudfront_key_value_store" "auth" {
  name    = "${var.bucket_name}-auth"
  comment = "basic-auth credential for ${var.bucket_name}"
}

locals {
  # The wallet's link pages (packages/web-wallet/src/App.tsx): paylinks, the pay and request pages,
  # connect links. As iOS 14+ AASA components, an app listed under applinks opens these links
  # instead of Safari; every other wallet page stays in the browser.
  link_components = [for path in ["/link", "/p", "/pay/?*", "/request", "/r", "/split", "/s", "/connect"] : { "/" = path }]
}

# Rendered with the wallet alias (the one host besides *.cloudfront.net that serves the bucket
# root, accepts public metrics and screening POSTs and serves the link-preview paths, the AASA and
# the asset links without a credential). function/viewer-request.test.mjs exercises the rendered
# function.
resource "aws_cloudfront_function" "viewer_request" {
  name    = "${var.bucket_name}-viewer-request"
  runtime = "cloudfront-js-2.0"
  publish = true
  code = templatefile("${path.module}/function/viewer-request.js", {
    wallet_hostname     = length(var.aliases) > 0 ? var.aliases[0] : ""
    basic_auth_required = var.basic_auth_required
    # A JS literal: each well-known path the wallet alias answers, to a string holding its JSON document.
    well_known = jsonencode(merge(
      length(var.ios_link_apps) == 0 ? {} : {
        "/.well-known/apple-app-site-association" = jsonencode({
          applinks = { details = [{ appIDs = var.ios_link_apps, components = local.link_components }] }
        })
      },
      length(var.android_link_apps) == 0 ? {} : {
        "/.well-known/assetlinks.json" = jsonencode([for app in var.android_link_apps : {
          relation = ["delegate_permission/common.handle_all_urls"]
          target = {
            namespace                = "android_app"
            package_name             = app.package_name
            sha256_cert_fingerprints = app.sha256_cert_fingerprints
          }
        }])
      },
    ))
  })
  key_value_store_associations = [aws_cloudfront_key_value_store.auth.arn]
}

# Issues the cookie that remembers a basic-auth login (function/viewer-response.js). Pages load
# through the default behavior, so it is the only one associated.
resource "aws_cloudfront_function" "viewer_response" {
  name    = "${var.bucket_name}-viewer-response"
  runtime = "cloudfront-js-2.0"
  publish = true
  code    = file("${path.module}/function/viewer-response.js")
}

# ─── /svc/* proxy Lambda ─────────────────────────────────────────────────────

# Refused without the CloudFront-stamped header, so the Function URL is not a basic-auth bypass.
# In tfstate like the tier's ALB origin-verify secret — an origin gate, not a user secret.
resource "random_password" "origin_verify" {
  length  = 48
  special = false
}

module "svc_proxy" {
  source = "../../../lib/lambda-function"

  name            = "${var.bucket_name}-svc-proxy"
  zip_path        = var.proxy_lambda_zip_path
  zip_source_hash = filebase64sha256(var.proxy_lambda_zip_path)
  handler         = "index.handler"
  runtime         = "nodejs24.x"
  timeout_seconds = 10

  env = {
    ORIGIN_VERIFY = random_password.origin_verify.result
    # The web-wallet/ bundle: PROXY_ROUTES (the route table) + the values its headers reference.
    SECRETS_PATH = var.secrets_path_prefix
  }

  subnet_ids         = var.svc_proxy_subnet_ids
  security_group_ids = var.svc_proxy_security_group_ids

  runtime_secret_arns = var.runtime_secret_arns
  tags                = var.tags
}

# Auth NONE: CloudFront OAC over Lambda URLs cannot sign POST bodies the browser doesn't hash
# (x-amz-content-sha256), so the gate is the origin-verify header check inside the handler.
resource "aws_lambda_function_url" "svc_proxy" {
  function_name      = module.svc_proxy.function_name
  authorization_type = "NONE"
}

resource "aws_lambda_permission" "svc_proxy_url" {
  statement_id           = "AllowPublicFunctionUrl"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = module.svc_proxy.function_name
  principal              = "*"
  function_url_auth_type = "NONE"
}

# ─── Response headers ────────────────────────────────────────────────────────

# COOP+COEP enable SharedArrayBuffer → threaded bb.js proving; they must be on EVERY response,
# including the SPA fallback. Deliberately no CSP — a strict one bricks wasm proving.
locals {
  isolation_headers = {
    "Cross-Origin-Opener-Policy"   = "same-origin"
    "Cross-Origin-Embedder-Policy" = "require-corp"
    "Permissions-Policy"           = "camera=(self), microphone=(), geolocation=(), payment=()"
  }
}

resource "aws_cloudfront_response_headers_policy" "security" {
  name    = "${var.bucket_name}-headers"
  comment = "cross-origin isolation + security headers for ${var.bucket_name}"

  security_headers_config {
    content_type_options { override = true }
    frame_options {
      frame_option = "DENY"
      override     = true
    }
    referrer_policy {
      referrer_policy = "no-referrer"
      override        = true
    }
  }

  custom_headers_config {
    dynamic "items" {
      for_each = local.isolation_headers
      content {
        header   = items.key
        value    = items.value
        override = true
      }
    }
  }
}

# ─── Distributions ───────────────────────────────────────────────────────────

# Cache-Control rides S3 object metadata set by the publish script (hashed assets immutable,
# the HTML pages + the unhashed sqlite pair no-cache); CachingOptimized honors it.
data "aws_cloudfront_cache_policy" "optimized" {
  name = "Managed-CachingOptimized"
}

data "aws_cloudfront_cache_policy" "disabled" {
  name = "Managed-CachingDisabled"
}

# Lambda URLs 403 when the Host header is forwarded; this managed policy forwards everything else,
# plus CloudFront's device-type and viewer location headers. The Lambda copies only the country and
# region, and only to the usage events route (lambda/index.mjs).
data "aws_cloudfront_origin_request_policy" "all_viewer_except_host" {
  name = "Managed-AllViewerExceptHostHeader"
}

locals {
  s3_origin_id    = "s3-${aws_s3_bucket.this.id}"
  proxy_origin_id = "svc-proxy"
  # https://<id>.lambda-url.<region>.on.aws/ -> hostname
  proxy_domain = replace(replace(aws_lambda_function_url.svc_proxy.function_url, "https://", ""), "/", "")
}

resource "aws_cloudfront_distribution" "this" {
  enabled             = true
  is_ipv6_enabled     = true
  comment             = "web wallet — ${var.bucket_name}"
  aliases             = var.aliases
  price_class         = "PriceClass_100"
  default_root_object = "index.html"
  web_acl_id          = var.web_acl_arn

  # Deliberately NO custom_error_response SPA fallback: a missing asset must 404, never serve
  # index.html — index.html where sqlite3.wasm was expected hangs the PXE boot forever. The SPA
  # rewrite happens in the viewer-request function, for extension-less non-/assets/ paths only.

  origin {
    domain_name              = aws_s3_bucket.this.bucket_regional_domain_name
    origin_id                = local.s3_origin_id
    origin_access_control_id = aws_cloudfront_origin_access_control.this.id
  }

  origin {
    domain_name = local.proxy_domain
    origin_id   = local.proxy_origin_id

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }

    custom_header {
      name  = "x-origin-verify"
      value = random_password.origin_verify.result
    }
  }

  default_cache_behavior {
    allowed_methods        = ["GET", "HEAD", "OPTIONS"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = local.s3_origin_id
    viewer_protocol_policy = "redirect-to-https"
    compress               = true

    cache_policy_id            = data.aws_cloudfront_cache_policy.optimized.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.viewer_request.arn
    }

    function_association {
      event_type   = "viewer-response"
      function_arn = aws_cloudfront_function.viewer_response.arn
    }
  }

  # One generic behavior; the Lambda's SSM route table decides which /svc/<name> paths exist.
  # Deployed builds dial account-service and the enclave by absolute URL, so nothing else claims
  # the prefix.
  ordered_cache_behavior {
    path_pattern           = "/svc/*"
    allowed_methods        = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = local.proxy_origin_id
    viewer_protocol_policy = "redirect-to-https"
    compress               = true

    cache_policy_id            = data.aws_cloudfront_cache_policy.disabled.id
    origin_request_policy_id   = data.aws_cloudfront_origin_request_policy.all_viewer_except_host.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security.id

    # The gate covers proxy paths except the public POST routes and the price GETs on the wallet alias.
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.viewer_request.arn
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

  tags = var.tags
}

# All of a tier's PR hosts share one distribution. Keeping previews off the canonical wallet
# distribution lets their viewer and rewritten paths be invalidated together without flushing the
# deployed wallet's cache.
resource "aws_cloudfront_distribution" "previews" {
  count = var.preview_wildcard_alias == null ? 0 : 1

  enabled             = true
  is_ipv6_enabled     = true
  comment             = "web wallet previews — ${var.bucket_name}"
  aliases             = var.preview_wildcard_alias == null ? [] : [var.preview_wildcard_alias]
  price_class         = "PriceClass_100"
  default_root_object = "index.html"

  origin {
    domain_name              = aws_s3_bucket.this.bucket_regional_domain_name
    origin_id                = local.s3_origin_id
    origin_access_control_id = aws_cloudfront_origin_access_control.this.id
  }

  origin {
    domain_name = local.proxy_domain
    origin_id   = local.proxy_origin_id

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }

    custom_header {
      name  = "x-origin-verify"
      value = random_password.origin_verify.result
    }
  }

  default_cache_behavior {
    allowed_methods        = ["GET", "HEAD", "OPTIONS"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = local.s3_origin_id
    viewer_protocol_policy = "redirect-to-https"
    compress               = true

    cache_policy_id            = data.aws_cloudfront_cache_policy.optimized.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security.id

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

    cache_policy_id            = data.aws_cloudfront_cache_policy.disabled.id
    origin_request_policy_id   = data.aws_cloudfront_origin_request_policy.all_viewer_except_host.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.viewer_request.arn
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
      values   = concat([aws_cloudfront_distribution.this.arn], aws_cloudfront_distribution.previews[*].arn)
    }
  }

  # Without ListBucket a missing key returns 403; with it, a clean 404. Either fails the wasm
  # fetch loudly (the point), but 404 is the honest signal.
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
      values   = concat([aws_cloudfront_distribution.this.arn], aws_cloudfront_distribution.previews[*].arn)
    }
  }
}

resource "aws_s3_bucket_policy" "this" {
  bucket = aws_s3_bucket.this.id
  policy = data.aws_iam_policy_document.bucket.json
}
