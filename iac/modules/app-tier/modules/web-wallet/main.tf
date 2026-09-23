# S3 + CloudFront hosts for the built web wallet, populated by the publish script
# (deployctl web deploy), NOT by Terraform. The serving contract — COOP/COEP, SPA rewrite for
# extension-less paths only, same-origin /svc/* proxying, no CSP — is specified in
# docs/deploy-runbook.md §3.1; the desktop launcher's local server is the parity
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

# Versioning is the rollback path: restore the previous index.html (it pins the previous hashed
# assets, which the publish never deletes) + invalidate.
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
# launch changes that explicit setting first, then removes the obsolete key. Preview hosts read a
# second key, "preview-basic-auth", that launch never removes: they fall back to "basic-auth" only
# while it exists and 503 with neither, whatever basic_auth_required says.
resource "aws_cloudfront_key_value_store" "auth" {
  name    = "${var.bucket_name}-auth"
  comment = "basic-auth credential for ${var.bucket_name}"
}

# Rendered with the wallet alias (the one host besides *.cloudfront.net that serves the bucket
# root, accepts public metrics POSTs and serves the link-preview paths without a credential) and
# the canonical hostname for the bridge exemption.
# With no campaign origin, the bridge hostname is empty and bridge requests remain gated.
# function/viewer-request.test.mjs exercises the rendered function.
resource "aws_cloudfront_function" "viewer_request" {
  name    = "${var.bucket_name}-viewer-request"
  runtime = "cloudfront-js-2.0"
  publish = true
  code = templatefile("${path.module}/function/viewer-request.js", {
    wallet_hostname     = length(var.aliases) > 0 ? var.aliases[0] : ""
    canonical_hostname  = local.canonical_hostname
    basic_auth_required = var.basic_auth_required
  })
  key_value_store_associations = [aws_cloudfront_key_value_store.auth.arn]

  lifecycle {
    precondition {
      condition     = var.campaign_origin == null || length(var.aliases) == 1
      error_message = "campaign_origin needs exactly one alias: the basic-auth exemption for /bridge.html is keyed on the canonical hostname."
    }
  }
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
  runtime         = "nodejs22.x"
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
# including the SPA fallback. Deliberately no CSP — a strict one bricks wasm proving. The one
# exception is the bridge policy below: /bridge.html carries `frame-ancestors <campaign origin>`
# in place of DENY, and nothing else.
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

# The bridge page the launch campaign frames: the same headers as `security` minus DENY, plus the
# single CSP directive that names who may frame it — the campaign, and the campaign's own PR
# previews, which serve under that host's wildcard (iac/launch-campaign dns.tf) and frame a paired
# wallet preview the same way. The directive only stops the embed being refused; the page it
# guards still accepts messages from the one origin its own build names. Created only with a
# campaign origin, and attached only to the /bridge.html behavior.
resource "aws_cloudfront_response_headers_policy" "bridge" {
  count = var.campaign_origin == null ? 0 : 1

  name    = "${var.bucket_name}-bridge-headers"
  comment = "frame-ancestors for the campaign hand-off bridge on ${var.bucket_name}"

  security_headers_config {
    content_type_options { override = true }
    referrer_policy {
      referrer_policy = "no-referrer"
      override        = true
    }
    content_security_policy {
      content_security_policy = "frame-ancestors ${var.campaign_origin} https://*.${trimprefix(var.campaign_origin, "https://")}"
      override                = true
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
# index.html + the unhashed sqlite pair no-cache); CachingOptimized honors it.
data "aws_cloudfront_cache_policy" "optimized" {
  name = "Managed-CachingOptimized"
}

data "aws_cloudfront_cache_policy" "disabled" {
  name = "Managed-CachingDisabled"
}

# Lambda URLs 403 when the Host header is forwarded; this managed policy forwards everything else.
data "aws_cloudfront_origin_request_policy" "all_viewer_except_host" {
  name = "Managed-AllViewerExceptHostHeader"
}

locals {
  s3_origin_id    = "s3-${aws_s3_bucket.this.id}"
  proxy_origin_id = "svc-proxy"
  # https://<id>.lambda-url.<region>.on.aws/ -> hostname
  proxy_domain = replace(replace(aws_lambda_function_url.svc_proxy.function_url, "https://", ""), "/", "")
  # The one host /bridge.html is served ungated on; empty when there is no campaign to frame it.
  canonical_hostname = var.campaign_origin == null || length(var.aliases) != 1 ? "" : var.aliases[0]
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

    # The gate covers proxy paths except the two public metrics POST routes on the wallet alias.
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.viewer_request.arn
    }
  }

  # The campaign hand-off bridge: the same S3 object serving as everything else, with the framing
  # policy in place of DENY. The viewer-request function still runs, so a preview host is still
  # prefixed and every other host still gated. Absent without a campaign origin.
  dynamic "ordered_cache_behavior" {
    for_each = var.campaign_origin == null ? [] : ["/bridge.html"]
    content {
      path_pattern           = ordered_cache_behavior.value
      allowed_methods        = ["GET", "HEAD", "OPTIONS"]
      cached_methods         = ["GET", "HEAD"]
      target_origin_id       = local.s3_origin_id
      viewer_protocol_policy = "redirect-to-https"
      compress               = true

      cache_policy_id            = data.aws_cloudfront_cache_policy.optimized.id
      response_headers_policy_id = aws_cloudfront_response_headers_policy.bridge[0].id

      function_association {
        event_type   = "viewer-request"
        function_arn = aws_cloudfront_function.viewer_request.arn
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

  tags = var.tags
}

# All PR hosts share one staging-only distribution. Keeping previews off the canonical wallet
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

  # The hand-off bridge on a preview host. The wildcard alias resolves here, not to the canonical
  # distribution, so the bridge policy has to be attached on this one too: the default behavior
  # above serves `security`, whose DENY makes the page unframeable and the hand-off fall back to a
  # second passkey prompt. Same page, same viewer-request function — which is what routes the
  # request into the host's own previews/ prefix, so each preview frames its own bridge.
  dynamic "ordered_cache_behavior" {
    for_each = var.campaign_origin == null ? [] : ["/bridge.html"]
    content {
      path_pattern           = ordered_cache_behavior.value
      allowed_methods        = ["GET", "HEAD", "OPTIONS"]
      cached_methods         = ["GET", "HEAD"]
      target_origin_id       = local.s3_origin_id
      viewer_protocol_policy = "redirect-to-https"
      compress               = true

      cache_policy_id            = data.aws_cloudfront_cache_policy.optimized.id
      response_headers_policy_id = aws_cloudfront_response_headers_policy.bridge[0].id

      function_association {
        event_type   = "viewer-request"
        function_arn = aws_cloudfront_function.viewer_request.arn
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
