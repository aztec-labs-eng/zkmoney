# WAF sees viewer paths before the edge rewrites /<code> to /invite/<code>. Include both
# shapes; assets and SPA navigation do not consume the API/invite rate budget.
module "waf" {
  source    = "../modules/lib/waf-managed"
  providers = { aws = aws.us_east_1 }
  name      = "launch-campaign-${var.environment}-cloudfront"
  scope     = "CLOUDFRONT"

  count_mode           = var.waf_count_mode
  rate_limit_per_5min  = var.waf_rate_limit_per_5min
  rate_limit_uri_regex = "^/(api/|invite/|[bcdfghjkmnpqrstvwxz23456789]{7}$)"
  # A privacy product must remain usable through Tor, VPNs and corporate proxies.
  block_anonymous_ips = false
  # Eligibility proofs exceed the managed rule's 8 KiB body ceiling. Other body rules still run.
  managed_rule_overrides   = { AWSManagedRulesCommonRuleSet = ["SizeRestrictions_BODY"] }
  log_retention_days       = 30
  sampled_requests_enabled = false # Log redaction does not protect request samples.
}
