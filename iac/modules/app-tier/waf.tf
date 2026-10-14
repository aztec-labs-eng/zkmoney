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

  count_mode               = var.backend_waf_count_mode
  trusted_proxy_ip_set_arn = aws_wafv2_ip_set.tier_egress.arn
  # account and entitlements are service-to-service calls with no viewer identity; only the two
  # viewer-bound routes leave the campaign NAT bucket and use the relayed address.
  forwarded_ip_proxy = length(var.backend_forwarded_viewer_proxy_ips) == 0 ? null : {
    source_ip_set_arn = aws_wafv2_ip_set.forwarded_viewer_proxy[0].arn
    header_name       = "x-obsidion-viewer-ip"
    host              = local.account_service_host
    uri_regex         = "^/domain/(available|sign)$"
  }
  # CCIP-Read traffic is heavier per IP than direct ALB.
  rate_limit_per_5min   = var.backend_waf_rate_limit_per_5min
  geo_blocked_countries = module.geo_policy.countries
  geo_blocked_regions   = module.geo_policy.regions
  geo_enforce           = var.backend_geo_enforce
  # Off deliberately: this is a privacy wallet, and the AnonymousIpList blocks Tor/VPN — exactly
  # the users the product serves. Revisit only with a concrete abuse signal.
  block_anonymous_ips = false
  # Golden-ticket and past-user proofs exceed the CommonRuleSet 8 KiB body ceiling; every other route keeps it.
  large_body_route = {
    host      = local.account_service_host
    method    = "POST"
    uri_regex = "^/domain/(golden-ticket|eligibility/(claim|grant))$"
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
  ]
  sampled_requests_enabled = false # Log redaction does not protect request samples.
}

# The tier's own services reach api.zk.money through the public edge, so this ACL sees their NAT
# address, not the viewer's. Geo-blocking that address blocks every viewer behind it.
resource "aws_wafv2_ip_set" "tier_egress" {
  provider = aws.us_east_1

  name               = "${local.name_prefix}-tier-egress"
  description        = "NAT egress of ${local.name_prefix}. Our own callers, never viewers."
  scope              = "CLOUDFRONT"
  ip_address_version = "IPV4"
  addresses          = [for ip in module.core.nat_public_ips : "${ip}/32"]
}

# Unlike tier_egress, these callers must still traverse geo and managed rules. After those checks,
# waf-managed rate-limits each relayed viewer independently and only then exempts the proxy address
# from the generic source-IP bucket.
resource "aws_wafv2_ip_set" "forwarded_viewer_proxy" {
  provider = aws.us_east_1
  count    = length(var.backend_forwarded_viewer_proxy_ips) == 0 ? 0 : 1

  name               = "${local.name_prefix}-forwarded-viewer-proxy"
  description        = "Trusted proxies that relay an authenticated viewer address"
  scope              = "CLOUDFRONT"
  ip_address_version = "IPV4"
  addresses          = [for ip in var.backend_forwarded_viewer_proxy_ips : "${ip}/32"]
}

module "geo_policy" {
  source = "../lib/geo-policy"
}

# The wallet front end gets its own ACL so its rate rule counts /svc JSON, not the SPA's static GETs.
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

  geo_blocked_countries = module.geo_policy.countries
  geo_blocked_regions   = module.geo_policy.regions
  geo_enforce           = var.web_wallet_geo_enforce

  # Off deliberately: a privacy wallet must remain usable through Tor, VPNs and corporate proxies.
  block_anonymous_ips = false

  log_retention_days       = 30
  sampled_requests_enabled = false # Staging viewers send basic-auth; redaction does not cover samples.
}

# The prod-preview host reaches prod APIs from the staging account, outside prod's edge ACLs, so it
# carries its own ACL. Geo counts: testers are in blocked geos.
module "waf_web_wallet_prod_previews" {
  count  = local.web_wallet_prod_previews_enabled ? 1 : 0
  source = "../lib/waf-managed"
  providers = {
    aws = aws.us_east_1
  }

  name  = "${local.name_prefix}-web-wallet-prod-previews"
  scope = "CLOUDFRONT"

  rate_limit_per_5min  = var.web_wallet_waf_rate_limit_per_5min
  rate_limit_uri_regex = "^/(svc|api|invite)/"

  geo_blocked_countries = module.geo_policy.countries
  geo_blocked_regions   = module.geo_policy.regions
  geo_enforce           = false

  block_anonymous_ips = false
  # Campaign previews post eligibility proofs past the managed rule's 8 KiB body ceiling, as on the
  # campaign ACL.
  managed_rule_overrides = { AWSManagedRulesCommonRuleSet = ["SizeRestrictions_BODY"] }

  log_retention_days       = 30
  sampled_requests_enabled = false # Viewers send basic-auth; redaction does not cover samples.
}
