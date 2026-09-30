# WAF sees viewer paths before edge rewrites. Bare codes are API traffic only on the invite
# host; the same path on the canonical site is SPA navigation and must not spend this budget.
module "waf" {
  source    = "../modules/lib/waf-managed"
  providers = { aws = aws.us_east_1 }
  name      = "launch-campaign-${var.environment}-cloudfront"
  scope     = "CLOUDFRONT"

  count_mode            = coalesce(var.waf_count_mode, var.environment != "prod")
  geo_blocked_countries = module.geo_policy.countries
  geo_blocked_regions   = module.geo_policy.regions
  geo_enforce           = var.environment == "prod"
  rate_limit_per_5min   = var.waf_rate_limit_per_5min
  rate_limit_uri_regex  = "^/(api/|invite/)"
  rate_limit_additional_host_path = local.invite_enabled ? {
    host      = local.invite_domain
    uri_regex = "^/[bcdfghjkmnpqrstvwxz23456789]{7}$"
  } : null
  # Lookups that reach the app write a database counter and call account-service. The app admits at
  # most 90 per address in any 300 s (15 per fixed minute), so this blocks only addresses it refuses.
  route_rate_limits = {
    RateLimitNameAvailability = { uri_regex = "^/api/registration/available$", limit_per_5min = 100 }
  }
  # A privacy product must remain usable through Tor, VPNs and corporate proxies.
  block_anonymous_ips = false
  # Eligibility proofs exceed the managed rule's 8 KiB body ceiling. Other body rules still run.
  managed_rule_overrides = { AWSManagedRulesCommonRuleSet = ["SizeRestrictions_BODY"] }
  # AWS ships its list of addresses active in DDoS attacks as Count.
  managed_rule_blocks      = { AWSManagedRulesAmazonIpReputationList = ["AWSManagedIPDDoSList"] }
  log_retention_days       = 30
  redacted_headers         = ["authorization", "cookie", "x-campaign-origin-verify"]
  sampled_requests_enabled = false # Log redaction does not protect request samples.
}

module "geo_policy" {
  source = "../modules/lib/geo-policy"
}
