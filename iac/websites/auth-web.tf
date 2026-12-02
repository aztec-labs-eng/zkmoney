data "aws_acm_certificate" "auth_web" {
  count       = local.production ? 1 : 0
  provider    = aws.us_east_1
  domain      = "*.zk.money"
  statuses    = ["ISSUED"]
  types       = ["AMAZON_ISSUED"]
  most_recent = true
}

resource "aws_cloudfront_response_headers_policy" "auth_web" {
  count = local.production ? 1 : 0
  name  = "obsidion-prod-auth-web"
  cors_config {
    access_control_allow_credentials = false
    access_control_allow_headers { items = ["*"] }
    access_control_allow_methods { items = ["GET", "HEAD"] }
    access_control_allow_origins { items = ["*"] }
    origin_override = true
  }
  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 63072000
      override                   = true
    }
  }
}

module "auth_web" {
  count                      = local.production ? 1 : 0
  source                     = "../modules/lib/static-site"
  bucket_name                = "obsidion-prod-auth-web"
  aliases                    = ["auth.zk.money"]
  acm_certificate_arn        = data.aws_acm_certificate.auth_web[0].arn
  http_version               = "http2"
  response_headers_policy_id = aws_cloudfront_response_headers_policy.auth_web[0].id
}

# WebAuthn RP origin.
resource "aws_route53_record" "auth_web" {
  count   = local.production ? 1 : 0
  zone_id = data.aws_route53_zone.apex.zone_id
  name    = "auth"
  type    = "CNAME"
  ttl     = 300
  records = [module.auth_web[0].distribution_domain]
}
