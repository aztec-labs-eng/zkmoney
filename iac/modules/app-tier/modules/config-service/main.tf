# S3 + CloudFront static store for public wallet config profiles: one document per version at
# profiles/<generation>/<version>.json and a mutable current.json beside them, populated by the deploy's
# publisher, NOT by Terraform. The cache policy holds TTLs short because current is rewritten on a
# cutover and a same-commit deploy retry may correct its allocated version in place.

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

resource "aws_s3_bucket_versioning" "this" {
  bucket = aws_s3_bucket.this.id
  versioning_configuration { status = "Enabled" }
}

# Lets S3 answer preflight OPTIONS. GET/HEAD responses get their CORS headers
# from the CloudFront policy below, which overrides whatever S3 says.
resource "aws_s3_bucket_cors_configuration" "this" {
  bucket = aws_s3_bucket.this.id

  cors_rule {
    allowed_methods = ["GET", "HEAD"]
    allowed_origins = ["*"]
    allowed_headers = ["*"]
    max_age_seconds = 3600
  }
}

# CloudFront in front of the bucket, OAC-only access. Public traffic hits the
# distribution, never the bucket directly.
resource "aws_cloudfront_origin_access_control" "this" {
  name                              = "${var.bucket_name}-oac"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# Profiles are public unauthenticated JSON fetched by wallets on many origins
# (wallet hosts, localhost dev), so `*` is the right allow-list.
resource "aws_cloudfront_response_headers_policy" "cors" {
  count = var.cors_policy_id == null ? 1 : 0

  name    = "${var.bucket_name}-cors"
  comment = "CORS for ${var.bucket_name}"

  cors_config {
    access_control_allow_credentials = false
    access_control_max_age_sec       = 3600
    origin_override                  = true

    access_control_allow_headers { items = ["*"] }
    access_control_allow_methods { items = ["GET", "HEAD", "OPTIONS"] }
    access_control_allow_origins { items = ["*"] }
  }
}

# Cache key omits headers so forwarding Origin to S3 (for preflight) doesn't fragment the cache —
# the allow-origin response is `*` regardless of caller. max_ttl stays low: every object is a
# mutable document, and an appended version must propagate within minutes.
resource "aws_cloudfront_cache_policy" "this" {
  name    = "${var.bucket_name}-cache"
  comment = "Cache key + TTLs for ${var.bucket_name}"

  min_ttl     = 0
  default_ttl = 60
  max_ttl     = 300

  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_brotli = true
    enable_accept_encoding_gzip   = true

    cookies_config { cookie_behavior = "none" }
    headers_config { header_behavior = "none" }
    query_strings_config { query_string_behavior = "none" }
  }
}

# Forwards Origin + Access-Control-Request-* to S3 so preflights reach the CORS
# rule above.
data "aws_cloudfront_origin_request_policy" "cors_s3" {
  name = "Managed-CORS-S3Origin"
}

resource "aws_cloudfront_distribution" "this" {
  enabled         = true
  is_ipv6_enabled = true
  comment         = "config service — ${var.bucket_name}"
  aliases         = var.aliases
  price_class     = "PriceClass_100"

  # No default_root_object: a profile fetch is always an explicit
  # profiles/<generation>/current.json — there is deliberately no "default profile".

  origin {
    domain_name              = aws_s3_bucket.this.bucket_regional_domain_name
    origin_id                = "s3-${aws_s3_bucket.this.id}"
    origin_access_control_id = aws_cloudfront_origin_access_control.this.id
  }

  default_cache_behavior {
    allowed_methods        = ["GET", "HEAD", "OPTIONS"]
    cached_methods         = ["GET", "HEAD"]
    target_origin_id       = "s3-${aws_s3_bucket.this.id}"
    viewer_protocol_policy = "redirect-to-https"
    compress               = true

    cache_policy_id            = aws_cloudfront_cache_policy.this.id
    origin_request_policy_id   = data.aws_cloudfront_origin_request_policy.cors_s3.id
    response_headers_policy_id = coalesce(var.cors_policy_id, one(aws_cloudfront_response_headers_policy.cors[*].id))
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

# The policy got a count with cors_policy_id; a state from before keeps its policy.
moved {
  from = aws_cloudfront_response_headers_policy.cors
  to   = aws_cloudfront_response_headers_policy.cors[0]
}
