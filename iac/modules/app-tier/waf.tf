# The shared backend CloudFront WAF covers account-service and zkmoney-api. The ALB SG restricts
# ingress to the CloudFront prefix list, so direct ALB hits get RST.

moved {
  from = module.waf_cloudfront
  to   = module.waf_cloudfront[0]
}

moved {
  from = aws_wafv2_ip_set.tier_egress
  to   = aws_wafv2_ip_set.tier_egress[0]
}

module "waf_cloudfront" {
  count  = var.waf_enabled ? 1 : 0
  source = "../lib/waf-managed"
  providers = {
    aws = aws.us_east_1
  }

  name        = "${local.name_prefix}-cloudfront"
  description = var.waf_description
  scope       = "CLOUDFRONT"

  count_mode               = var.backend_waf_count_mode
  trusted_proxy_ip_set_arn = aws_wafv2_ip_set.tier_egress[0].arn
  # CCIP-Read traffic is heavier per IP than direct ALB.
  rate_limit_per_5min   = var.backend_waf_rate_limit_per_5min
  geo_blocked_countries = module.geo_policy.countries
  geo_blocked_regions   = module.geo_policy.regions
  geo_enforce           = var.backend_geo_enforce
  # Off deliberately: this is a privacy wallet, and the AnonymousIpList blocks Tor/VPN — exactly
  # the users the product serves. Revisit only with a concrete abuse signal.
  block_anonymous_ips = false
  # Golden-ticket and past-user proofs exceed the CommonRuleSet 8 KiB body ceiling, and a sign-up's sweep calldata
  # can; every other route keeps it.
  large_body_route = {
    host      = local.account_service_host
    method    = "POST"
    uri_regex = "^/domain/(golden-ticket|deposit-receipt|eligibility/(claim|grant))$"
  }
  # Each waitlist post stores an email, so a visitor gets a few, not the shared ceiling.
  # (?i) because Express routes /V1/WAITLIST too.
  route_rate_limits = {
    Waitlist = { uri_regex = "(?i)^/v1/waitlist/?$", limit_per_5min = 20 }
  }

  log_retention_days = var.backend_waf_log_retention_days
  redacted_headers = [
    "authorization",
    "cookie",
    "x-metrics-key",
    "x-obsidion-bootstrap-signature",
    "x-obsidion-proxy-token",
    "x-obsidion-viewer-ip",
    # The /svc proxy's country and region, sent on every usage event before the API decides which
    # events may keep them (web-wallet/lambda/index.mjs).
    "x-viewer-geo",
    # The /svc proxy's copy of the viewer's User-Agent, sent on every usage event.
    "x-viewer-user-agent",
  ]
  sampled_requests_enabled = false # Log redaction does not protect request samples.
}

# The tier's own services reach api.zk.money through the public edge, so this ACL sees their NAT
# address, not the viewer's. Geo-blocking that address blocks every viewer behind it.
resource "aws_wafv2_ip_set" "tier_egress" {
  count    = var.waf_enabled ? 1 : 0
  provider = aws.us_east_1

  name               = "${local.name_prefix}-tier-egress"
  description        = "NAT egress of ${local.name_prefix}. Our own callers, never viewers."
  scope              = "CLOUDFRONT"
  ip_address_version = "IPV4"
  addresses          = [for ip in local.core.nat_public_ips : "${ip}/32"]
}

module "geo_policy" {
  source = "../lib/geo-policy"
}

# The wallet front end gets its own ACL so its rate rule counts /svc JSON, not the SPA's static GETs.
module "waf_web_wallet" {
  count  = var.waf_enabled && var.enable_web_wallet ? 1 : 0
  source = "../lib/waf-managed"
  providers = {
    aws = aws.us_east_1
  }

  name  = "${local.name_prefix}-web-wallet"
  scope = "CLOUDFRONT"

  count_mode           = var.web_wallet_waf_count_mode
  rate_limit_per_5min  = var.web_wallet_waf_rate_limit_per_5min
  rate_limit_uri_regex = "^/svc/"

  geo_blocked_countries = module.geo_policy.countries
  geo_blocked_regions   = module.geo_policy.regions
  geo_enforce           = var.web_wallet_geo_enforce

  # Off deliberately: a privacy wallet must remain usable through Tor, VPNs and corporate proxies.
  block_anonymous_ips = false

  log_retention_days       = 30
  sampled_requests_enabled = false # Staging viewers send basic-auth; redaction does not cover samples.
}

# Wallet previews have their own ACL. Geo counts: testers are in blocked geos.
module "waf_web_wallet_prod_previews" {
  count  = var.waf_enabled && local.web_wallet_prod_previews_enabled ? 1 : 0
  source = "../lib/waf-managed"
  providers = {
    aws = aws.us_east_1
  }

  name  = "${local.name_prefix}-web-wallet-prod-previews"
  scope = "CLOUDFRONT"

  rate_limit_per_5min  = var.web_wallet_waf_rate_limit_per_5min
  rate_limit_uri_regex = "^/svc/"

  geo_blocked_countries = module.geo_policy.countries
  geo_blocked_regions   = module.geo_policy.regions
  geo_enforce           = false

  block_anonymous_ips = false
  # Report details can exceed 8 KiB; all other preview requests keep the size rule.
  large_body_route = local.web_wallet_prod_previews_enabled ? {
    host_regex = "^wallet-pr-[0-9]+\\.${replace(var.web_wallet_prod_preview_zone, ".", "\\.")}$"
    method     = "POST"
    uri_regex  = "^/svc/usage/error-reports$"
  } : null

  log_retention_days       = 30
  sampled_requests_enabled = false # Viewers send basic-auth; redaction does not cover samples.
}
