# The shared backend CloudFront WAF covers account-service and zkmoney-api. The ALB SG restricts
# ingress to the CloudFront prefix list, so direct ALB hits get RST.

module "waf_cloudfront" {
  source = "../lib/waf-managed"
  providers = {
    aws = aws.us_east_1
  }

  name        = "${local.name_prefix}-cloudfront"
  description = var.waf_description
  scope       = "CLOUDFRONT"

  count_mode = var.backend_waf_count_mode
  # CCIP-Read traffic is heavier per IP than direct ALB.
  rate_limit_per_5min   = var.backend_waf_rate_limit_per_5min
  geo_blocked_countries = module.geo_policy.countries
  geo_blocked_regions   = module.geo_policy.regions
  geo_enforce           = var.backend_geo_enforce
  # No geo_block_body: account-service and zkmoney-api answer clients, not browsers.

  # Off deliberately: this is a privacy wallet, and the AnonymousIpList blocks Tor/VPN — exactly
  # the users the product serves. Revisit only with a concrete abuse signal.
  block_anonymous_ips = false

  log_retention_days = var.backend_waf_log_retention_days
  redacted_headers = [
    "authorization",
    "cookie",
    "x-metrics-key",
    "x-obsidion-bootstrap-signature",
    "x-obsidion-proxy-token",
    "x-obsidion-viewer-ip",
  ]
  sampled_requests_enabled = false # Log redaction does not protect request samples.
}

module "geo_policy" {
  source = "../lib/geo-policy"
}

# The wallet front end gets its own ACL: the shared one already blocks, and the SPA's static GETs
# plus /svc JSON have not been observed under managed rules yet.
module "waf_web_wallet" {
  count  = var.enable_web_wallet ? 1 : 0
  source = "../lib/waf-managed"
  providers = {
    aws = aws.us_east_1
  }

  name  = "${local.name_prefix}-web-wallet"
  scope = "CLOUDFRONT"

  count_mode           = var.web_wallet_waf_count_mode
  rate_limit_per_5min  = var.web_wallet_waf_rate_limit_per_5min
  rate_limit_uri_regex = "^/svc/"

  geo_blocked_countries  = module.geo_policy.countries
  geo_blocked_regions    = module.geo_policy.regions
  geo_enforce            = var.web_wallet_geo_enforce
  geo_block_body         = module.geo_policy.block_page
  geo_block_content_type = "TEXT_HTML"

  # Off deliberately: a privacy wallet must remain usable through Tor, VPNs and corporate proxies.
  block_anonymous_ips = false

  log_retention_days       = 30
  sampled_requests_enabled = false # Staging viewers send basic-auth; redaction does not cover samples.
}
