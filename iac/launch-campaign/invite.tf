# The bare-domain invite flavor (INVITE_LINK_BASE_URL = https://invite.<env>...). On Vercel,
# inviteDomainRewrite in middleware.ts rewrites <host>/<code> to the API's /invite/<code>. CloudFront
# behaviors are path-based, and the site distribution's static policies would drop the landing's
# cookies and the origin stamp, so the invite host is its own distribution with the API as its only
# origin. Valid invite links honor the site's KeyValueStore basic-auth curtain; other paths redirect
# to the site, which applies the same curtain.

resource "aws_cloudfront_function" "invite_viewer_request" {
  count   = local.invite_enabled ? 1 : 0
  name    = "${local.frontend_name}-invite-viewer-request"
  runtime = "cloudfront-js-2.0"
  publish = true
  code = templatefile("${path.module}/function/viewer-request.js.tftpl", {
    mode                = "invite"
    basic_auth_required = local.basic_auth_required
    site_host           = local.site_host
    invite_host         = local.invite_domain
    preview_host_suffix = ""
  })
  key_value_store_associations = [aws_cloudfront_key_value_store.frontend_auth.arn]
}

resource "aws_cloudfront_distribution" "invite" {
  count = local.invite_enabled ? 1 : 0

  web_acl_id      = module.waf.web_acl_arn
  enabled         = true
  is_ipv6_enabled = true
  http_version    = "http2and3"
  comment         = "launch-campaign invite host (${var.environment})"
  aliases         = [local.invite_domain]
  price_class     = "PriceClass_100"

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
    allowed_methods          = ["GET", "HEAD", "OPTIONS"]
    cached_methods           = ["GET", "HEAD"]
    target_origin_id         = local.api_origin_id
    viewer_protocol_policy   = "redirect-to-https"
    compress                 = true
    cache_policy_id          = data.aws_cloudfront_cache_policy.disabled.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.api.id

    function_association {
      event_type   = "viewer-request"
      function_arn = local.campaign_closed ? aws_cloudfront_function.closed_redirect[0].arn : aws_cloudfront_function.invite_viewer_request[0].arn
    }

    function_association {
      event_type   = "viewer-response"
      function_arn = aws_cloudfront_function.frontend_viewer_response.arn
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = local.site_certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }
}
