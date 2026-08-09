# Single CloudFront WAF covers all public services. ALB SG restricts ingress
# to the CloudFront prefix list; direct ALB hits get RST. (A regional waf_alb
# module was dropped when the public services moved behind CloudFront.)

module "waf_cloudfront" {
  source = "../lib/waf-managed"
  providers = {
    aws = aws.us_east_1
  }

  name        = "${local.name_prefix}-cloudfront"
  description = var.waf_description
  scope       = "CLOUDFRONT"

  rate_limit_per_5min = 5000 # CCIP-Read traffic is heavier per IP than direct ALB
  # Off deliberately: this is a privacy wallet — the AnonymousIpList blocks Tor /
  # VPN / hosting ranges, i.e. exactly the users the product serves. Revisit only
  # with a concrete abuse signal.
  block_anonymous_ips = false
}
