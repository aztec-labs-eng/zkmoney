# WAF sees viewer paths before edge rewrites. Bare codes are API traffic only on the invite
# host; the same path on the canonical site is SPA navigation and must not spend this budget.
module "waf" {
  source    = "../modules/lib/waf-managed"
  providers = { aws = aws.us_east_1 }
  name      = "launch-campaign-${var.environment}-cloudfront"
  scope     = "CLOUDFRONT"

  count_mode            = var.waf_count_mode
  geo_blocked_countries = module.geo_policy.countries
  geo_blocked_regions   = module.geo_policy.regions
  geo_enforce           = var.environment == "prod"
  # Viewers here are browsers, so a blocked one gets the wallet's own frame, not a bare string.
  geo_block_body         = module.geo_policy.block_page
  geo_block_content_type = "TEXT_HTML"
  rate_limit_per_5min    = var.waf_rate_limit_per_5min
  rate_limit_uri_regex   = "^/(api/|invite/)"
  rate_limit_additional_host_path = local.invite_enabled ? {
    host      = local.invite_domain
    uri_regex = "^/[bcdfghjkmnpqrstvwxz23456789]{7}$"
  } : null
  # A privacy product must remain usable through Tor, VPNs and corporate proxies.
  block_anonymous_ips = false
  # Eligibility proofs exceed the managed rule's 8 KiB body ceiling. Other body rules still run.
  managed_rule_overrides   = { AWSManagedRulesCommonRuleSet = ["SizeRestrictions_BODY"] }
  log_retention_days       = 30
  redacted_headers         = ["authorization", "cookie", "x-campaign-origin-verify"]
  sampled_requests_enabled = false # Log redaction does not protect request samples.
}

module "geo_policy" {
  source = "../modules/lib/geo-policy"
}
