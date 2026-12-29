# A zone apex (plus any sibling hosts) on one distribution serving the site from its bucket.
# function/apex-site.js redirects short links to the wallet's pages, answers the well-known documents
# and writes a donation link's share page.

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
  apex = var.hosts[0]
  # The short-link paths function/apex-site.js redirects, as iOS 14+ AASA components: an app the
  # AASA lists under applinks opens these links instead of Safari.
  link_components = [for path in ["/p", "/r", "/s", "/connect", "/pay/?*"] : { "/" = path }]
}

resource "aws_cloudfront_function" "apex_links" {
  name    = "${replace(local.apex, ".", "-")}-apex-links"
  runtime = "cloudfront-js-2.0"
  comment = "${local.apex} apex: short links to the wallet's pages, the rest to the site"
  publish = true
  code = templatefile("${path.module}/function/apex-site.js", {
    wallet_origin = "https://${var.wallet_host}"
    apex_origin   = "https://${local.apex}"
    # A JS literal: each well-known path the apex answers, to a string holding its JSON document.
    well_known = jsonencode({
      for uri, document in {
        # Passkeys (get_login_creds) and app links (handle_all_urls), one statement per app and relation.
        "/.well-known/assetlinks.json" = length(var.android_apps) + length(var.android_link_apps) == 0 ? null : jsonencode(concat(
          [for app in var.android_apps : {
            relation = ["delegate_permission/common.get_login_creds"]
            target = {
              namespace                = "android_app"
              package_name             = app.package_name
              sha256_cert_fingerprints = app.sha256_cert_fingerprints
            }
          }],
          [for app in var.android_link_apps : {
            relation = ["delegate_permission/common.handle_all_urls"]
            target = {
              namespace                = "android_app"
              package_name             = app.package_name
              sha256_cert_fingerprints = app.sha256_cert_fingerprints
            }
          }],
        ))
        "/.well-known/apple-app-site-association" = length(var.ios_apps) + length(var.ios_link_apps) == 0 ? null : jsonencode(merge(
          length(var.ios_link_apps) == 0 ? {} : {
            applinks = { details = [{ appIDs = var.ios_link_apps, components = local.link_components }] }
          },
          length(var.ios_apps) == 0 ? {} : { webcredentials = { apps = var.ios_apps } },
        ))
      } : uri => document if document != null
    })
  })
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

# X shows the donation card (/xcard/*) as a Player Card; no other site may frame it.
resource "aws_cloudfront_response_headers_policy" "xcard" {
  name    = "${replace(local.apex, ".", "-")}-xcard"
  comment = "${local.apex} donation card: framed only by X"

  security_headers_config {
    content_security_policy {
      content_security_policy = "frame-ancestors 'self' https://x.com https://twitter.com https://*.x.com https://*.twitter.com"
      override                = true
    }
  }
}

data "aws_cloudfront_response_headers_policy" "simple_cors" {
  name = "Managed-SimpleCORS"
}

resource "aws_cloudfront_distribution" "apex" {
  enabled             = true
  is_ipv6_enabled     = true
  http_version        = "http2and3"
  price_class         = "PriceClass_100"
  comment             = var.comment
  aliases             = var.hosts
  default_root_object = "index.html"

  origin {
    origin_id                = "site"
    domain_name              = aws_s3_bucket.site.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.site.id
  }

  default_cache_behavior {
    target_origin_id       = "site"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    cache_policy_id        = "658327ea-f89d-4fab-a63d-7e88639e58f6" # Managed-CachingOptimized

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.apex_links.arn
    }
  }

  # The site's fonts, which the WAF geo-block page on other hosts loads cross-origin. The function
  # handles no path under it.
  ordered_cache_behavior {
    path_pattern               = "/fonts/*"
    target_origin_id           = "site"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    cache_policy_id            = "658327ea-f89d-4fab-a63d-7e88639e58f6" # Managed-CachingOptimized
    response_headers_policy_id = data.aws_cloudfront_response_headers_policy.simple_cors.id
  }

  # The donation card, which only X may frame. The function handles no path under it.
  ordered_cache_behavior {
    path_pattern               = "/xcard/*"
    target_origin_id           = "site"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    cache_policy_id            = "658327ea-f89d-4fab-a63d-7e88639e58f6" # Managed-CachingOptimized
    response_headers_policy_id = aws_cloudfront_response_headers_policy.xcard.id
  }

  # A missing key is a 404 (the bucket policy grants ListBucket), and it shows the site's page.
  custom_error_response {
    error_code         = 404
    response_code      = 404
    response_page_path = "/not-found.html"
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
# Populated by the publish script, not Terraform.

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
