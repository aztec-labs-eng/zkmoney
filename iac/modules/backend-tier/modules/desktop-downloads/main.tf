# S3 + CloudFront public download origin for the Electron desktop wallet, populated by the desktop
# release-publish workflow, NOT by Terraform. Exists because the repo is private: GitHub release
# assets on a private repo need a token to fetch, and an installer download must not.
#
# Layout:
#   desktop/<version>/…   immutable per-release assets (installers, SHA256SUMS, *.blockmap)
#   desktop/latest/…      the newest release's assets, overwritten each release (electron-updater's
#                         latest*.yml lands here)
#   desktop/latest.json   small index the download page fetches cross-origin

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

# Versioning is the recovery path for the one mutable prefix: a bad `desktop/latest/…` overwrite is
# restorable, and the immutable per-version objects gain an audit trail of any accidental clobber.
resource "aws_s3_bucket_versioning" "this" {
  bucket = aws_s3_bucket.this.id
  versioning_configuration { status = "Enabled" }
}

# Installers are hundreds of MB, so unlike the JSON-only buckets this one needs housekeeping. The
# multipart rule matters most: the publish role has no s3:AbortMultipartUpload, so an interrupted
# upload leaves parts nothing can clean up but this.
resource "aws_s3_bucket_lifecycle_configuration" "this" {
  bucket = aws_s3_bucket.this.id

  rule {
    id     = "abort-incomplete-multipart"
    status = "Enabled"
    filter {}
    abort_incomplete_multipart_upload { days_after_initiation = 7 }
  }

  rule {
    id     = "expire-noncurrent"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration { noncurrent_days = var.noncurrent_version_retention_days }
  }
}

# Lets S3 answer preflight OPTIONS. GET/HEAD responses get their CORS headers from the CloudFront
# policies below, which override whatever S3 says.
resource "aws_s3_bucket_cors_configuration" "this" {
  bucket = aws_s3_bucket.this.id

  cors_rule {
    allowed_methods = ["GET", "HEAD"]
    allowed_origins = ["*"]
    allowed_headers = ["*"]
    max_age_seconds = 3600
  }
}

# CloudFront in front of the bucket, OAC-only access. Public traffic hits the distribution, never
# the bucket directly. Writes are governed IAM-side (the publish role), not by the bucket policy.
resource "aws_cloudfront_origin_access_control" "this" {
  name                              = "${var.bucket_name}-oac"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# ─── Cache + response headers, one pair per prefix class ─────────────────────
# `*` allow-origin because the download page is served from a different host (download.zk.money)
# than this origin and fetches latest.json cross-origin; the assets are public regardless.

resource "aws_cloudfront_response_headers_policy" "immutable" {
  name    = "${var.bucket_name}-immutable"
  comment = "CORS + immutable Cache-Control for ${var.bucket_name}"

  cors_config {
    access_control_allow_credentials = false
    access_control_max_age_sec       = 3600
    origin_override                  = true

    access_control_allow_headers { items = ["*"] }
    access_control_allow_methods { items = ["GET", "HEAD", "OPTIONS"] }
    access_control_allow_origins { items = ["*"] }
  }

  # A desktop/<version>/ object never changes, so browsers may keep it forever. Stamped here so the
  # guarantee doesn't depend on the uploader remembering --cache-control.
  custom_headers_config {
    items {
      header   = "Cache-Control"
      value    = "public, max-age=31536000, immutable"
      override = true
    }
  }
}

resource "aws_cloudfront_response_headers_policy" "latest" {
  name    = "${var.bucket_name}-latest"
  comment = "CORS + short Cache-Control for ${var.bucket_name} latest*"

  cors_config {
    access_control_allow_credentials = false
    access_control_max_age_sec       = 3600
    origin_override                  = true

    access_control_allow_headers { items = ["*"] }
    access_control_allow_methods { items = ["GET", "HEAD", "OPTIONS"] }
    access_control_allow_origins { items = ["*"] }
  }

  # Mutable pointers: a viewer that cached them must notice the next release quickly, and the update
  # checker polls them.
  custom_headers_config {
    items {
      header   = "Cache-Control"
      value    = "public, max-age=${var.latest_ttl_seconds}"
      override = true
    }
  }
}

# Cache key omits headers so forwarding Origin to S3 (for preflight) doesn't fragment the cache —
# the allow-origin response is `*` regardless of caller.
resource "aws_cloudfront_cache_policy" "immutable" {
  name    = "${var.bucket_name}-immutable"
  comment = "Long TTLs for immutable ${var.bucket_name} release assets"

  min_ttl     = 0
  default_ttl = 31536000
  max_ttl     = 31536000

  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_brotli = true
    enable_accept_encoding_gzip   = true

    cookies_config { cookie_behavior = "none" }
    headers_config { header_behavior = "none" }
    query_strings_config { query_string_behavior = "none" }
  }
}

# The publish workflow also invalidates /desktop/latest* on every release, so this TTL only bounds
# how stale an un-invalidated edge can be.
resource "aws_cloudfront_cache_policy" "latest" {
  name    = "${var.bucket_name}-latest"
  comment = "Short TTLs for the mutable ${var.bucket_name} latest* pointers"

  min_ttl     = 0
  default_ttl = var.latest_ttl_seconds
  max_ttl     = var.latest_ttl_seconds

  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_brotli = true
    enable_accept_encoding_gzip   = true

    cookies_config { cookie_behavior = "none" }
    headers_config { header_behavior = "none" }
    query_strings_config { query_string_behavior = "none" }
  }
}

# Forwards Origin + Access-Control-Request-* to S3 so preflights reach the CORS rule above.
data "aws_cloudfront_origin_request_policy" "cors_s3" {
  name = "Managed-CORS-S3Origin"
}

resource "aws_cloudfront_distribution" "this" {
  enabled         = true
  is_ipv6_enabled = true
  comment         = "desktop wallet downloads — ${var.bucket_name}"
  aliases         = var.aliases
  price_class     = "PriceClass_100"

  # No default_root_object: every fetch is an explicit desktop/… path. The human-facing entry point
  # is the download page, not this origin's root.

  origin {
    domain_name              = aws_s3_bucket.this.bucket_regional_domain_name
    origin_id                = "s3-${aws_s3_bucket.this.id}"
    origin_access_control_id = aws_cloudfront_origin_access_control.this.id
  }

  # Everything not matched by the ordered behavior below is a desktop/<version>/ asset.
  default_cache_behavior {
    allowed_methods        = ["GET", "HEAD", "OPTIONS"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = "s3-${aws_s3_bucket.this.id}"
    viewer_protocol_policy = "redirect-to-https"
    compress               = true

    cache_policy_id            = aws_cloudfront_cache_policy.immutable.id
    origin_request_policy_id   = data.aws_cloudfront_origin_request_policy.cors_s3.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.immutable.id
  }

  # One pattern covers both mutable things — the latest/ directory and the latest.json index.
  ordered_cache_behavior {
    path_pattern           = "/desktop/latest*"
    allowed_methods        = ["GET", "HEAD", "OPTIONS"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = "s3-${aws_s3_bucket.this.id}"
    viewer_protocol_policy = "redirect-to-https"
    compress               = true

    cache_policy_id            = aws_cloudfront_cache_policy.latest.id
    origin_request_policy_id   = data.aws_cloudfront_origin_request_policy.cors_s3.id
    response_headers_policy_id = aws_cloudfront_response_headers_policy.latest.id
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

# Bucket policy: only the CloudFront distribution can read.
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
