# A zone apex (plus any sibling hosts) on one distribution, with the site's bucket. Short links
# redirect to the wallet's pages. With serve_site, everything else is the site in the bucket
# (function/apex-site.js); without it, everything else redirects to the wallet's root and the
# origin is a placeholder.

terraform {
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source                = "hashicorp/aws"
      version               = "~> 6.0"
      configuration_aliases = [aws.us_east_1]
    }
  }
}

locals {
  apex      = var.hosts[0]
  origin_id = var.serve_site ? "site" : "placeholder"
}

resource "aws_cloudfront_function" "apex_links" {
  name    = "${replace(local.apex, ".", "-")}-apex-links"
  runtime = "cloudfront-js-2.0"
  comment = "${local.apex} apex: short links to the wallet's pages, the rest to ${var.serve_site ? "the site" : "its root"}"
  publish = true
  code = var.serve_site ? templatefile("${path.module}/function/apex-site.js", {
    wallet_origin = "https://${var.wallet_host}"
    # A JS literal: null, or a string holding the JSON document.
    asset_links = length(var.android_apps) == 0 ? "null" : jsonencode(jsonencode([
      for app in var.android_apps : {
        relation = ["delegate_permission/common.get_login_creds"]
        target = {
          namespace                = "android_app"
          package_name             = app.package_name
          sha256_cert_fingerprints = app.sha256_cert_fingerprints
        }
      }
    ]))
  }) : file("${path.module}/function/apex-links.js")
}

resource "aws_acm_certificate" "apex" {
  provider                  = aws.us_east_1
  domain_name               = local.apex
  subject_alternative_names = slice(var.hosts, 1, length(var.hosts))
  validation_method         = "DNS"

  lifecycle { create_before_destroy = true }
}

resource "aws_route53_record" "apex_cert_validation" {
  for_each = {
    for dvo in aws_acm_certificate.apex.domain_validation_options :
    dvo.domain_name => dvo if !contains(var.skip_validation_names, dvo.domain_name)
  }

  zone_id = var.zone_id
  name    = each.value.resource_record_name
  type    = each.value.resource_record_type
  records = [each.value.resource_record_value]
  ttl     = 60
}

resource "aws_acm_certificate_validation" "apex" {
  provider        = aws.us_east_1
  certificate_arn = aws_acm_certificate.apex.arn
  depends_on      = [aws_route53_record.apex_cert_validation]
}

resource "aws_cloudfront_distribution" "apex" {
  enabled             = true
  is_ipv6_enabled     = true
  http_version        = "http2and3"
  price_class         = "PriceClass_100"
  comment             = var.comment
  aliases             = var.hosts
  default_root_object = var.serve_site ? "index.html" : null

  dynamic "origin" {
    for_each = var.serve_site ? [] : [1]
    content {
      origin_id   = local.origin_id
      domain_name = var.wallet_host

      custom_origin_config {
        http_port              = 80
        https_port             = 443
        origin_protocol_policy = "https-only"
        origin_ssl_protocols   = ["TLSv1.2"]
      }
    }
  }

  dynamic "origin" {
    for_each = var.serve_site ? [1] : []
    content {
      origin_id                = local.origin_id
      domain_name              = aws_s3_bucket.site.bucket_regional_domain_name
      origin_access_control_id = aws_cloudfront_origin_access_control.site.id
    }
  }

  default_cache_behavior {
    target_origin_id       = local.origin_id
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = var.serve_site ? ["GET", "HEAD"] : ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods         = ["GET", "HEAD"]
    cache_policy_id = (var.serve_site
      ? "658327ea-f89d-4fab-a63d-7e88639e58f6" # Managed-CachingOptimized
      : "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" # Managed-CachingDisabled
    )

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.apex_links.arn
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.apex.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }
}

# Alias records, not CNAMEs: the apex can't CNAME.
resource "aws_route53_record" "apex" {
  for_each = toset(flatten([for h in var.hosts : ["${h}/A", "${h}/AAAA"]]))

  zone_id = var.zone_id
  name    = split("/", each.key)[0]
  type    = split("/", each.key)[1]

  alias {
    name                   = aws_cloudfront_distribution.apex.domain_name
    zone_id                = aws_cloudfront_distribution.apex.hosted_zone_id
    evaluate_target_health = false
  }
}

# ─── Site bucket ─────────────────────────────────────────────────────────────
# Populated by the publish script, not Terraform. Exists before serve_site so the site can be
# published before it goes live.

resource "aws_s3_bucket" "site" {
  bucket = "${replace(local.apex, ".", "-")}-apex-site"
}

resource "aws_s3_bucket_public_access_block" "site" {
  bucket                  = aws_s3_bucket.site.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_cloudfront_origin_access_control" "site" {
  name                              = "${replace(local.apex, ".", "-")}-apex-site-oac"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# ListBucket makes a missing key a 404 instead of a 403.
data "aws_iam_policy_document" "site" {

  statement {
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.site.arn}/*"]
    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.apex.arn]
    }
  }

  statement {
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.site.arn]
    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values   = [aws_cloudfront_distribution.apex.arn]
    }
  }
}

resource "aws_s3_bucket_policy" "site" {
  bucket = aws_s3_bucket.site.id
  policy = data.aws_iam_policy_document.site.json
}

# Staging's bucket predates this file's unconditional form.
moved {
  from = aws_s3_bucket.site[0]
  to   = aws_s3_bucket.site
}

moved {
  from = aws_s3_bucket_public_access_block.site[0]
  to   = aws_s3_bucket_public_access_block.site
}

moved {
  from = aws_cloudfront_origin_access_control.site[0]
  to   = aws_cloudfront_origin_access_control.site
}

moved {
  from = aws_s3_bucket_policy.site[0]
  to   = aws_s3_bucket_policy.site
}
