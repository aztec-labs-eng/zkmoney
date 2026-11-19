data "aws_route53_zone" "auth_web" {
  count = local.production ? 1 : 0
  name  = "zk.money"
}

resource "aws_acm_certificate" "auth_web" {
  count             = local.production ? 1 : 0
  provider          = aws.us_east_1
  domain_name       = "auth.zk.money"
  validation_method = "DNS"
  lifecycle { create_before_destroy = true }
}

resource "aws_route53_record" "auth_web_certificate" {
  for_each = local.production ? {
    for option in aws_acm_certificate.auth_web[0].domain_validation_options :
    option.domain_name => option
  } : {}

  zone_id = data.aws_route53_zone.auth_web[0].zone_id
  name    = each.value.resource_record_name
  type    = each.value.resource_record_type
  records = [each.value.resource_record_value]
  ttl     = 60
}

resource "aws_acm_certificate_validation" "auth_web" {
  count                   = local.production ? 1 : 0
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.auth_web[0].arn
  validation_record_fqdns = [for record in aws_route53_record.auth_web_certificate : record.fqdn]
}

resource "aws_cloudfront_response_headers_policy" "auth_web" {
  count = local.production ? 1 : 0
  name  = "obsidion-prod-auth-web"
  custom_headers_config {
    items {
      header   = "Access-Control-Allow-Origin"
      value    = "*"
      override = true
    }
  }
  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 63072000
      override                   = true
    }
  }
}

locals {
  auth_web_files = {
    "index.html" = {
      source       = "${path.module}/../../packages/auth-web/index.html"
      content_type = "text/html; charset=utf-8"
    }
    ".well-known/webauthn" = {
      source       = "${path.module}/../../packages/auth-web/public/.well-known/webauthn"
      content_type = "application/json"
    }
    "favicon.png" = {
      source       = "${path.module}/../../packages/auth-web/public/favicon.png"
      content_type = "image/png"
    }
  }
}

resource "aws_s3_object" "auth_web" {
  for_each   = local.production ? local.auth_web_files : {}
  depends_on = [module.auth_web]

  bucket        = module.auth_web[0].bucket_id
  key           = each.key
  source        = each.value.source
  source_hash   = filemd5(each.value.source)
  content_type  = each.value.content_type
  cache_control = "public, max-age=0, must-revalidate"
}
