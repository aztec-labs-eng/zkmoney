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
