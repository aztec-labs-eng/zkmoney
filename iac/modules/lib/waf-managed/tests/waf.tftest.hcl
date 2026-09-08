# Exercise provider validation for real input combinations without contacting AWS.
# Deliberately no assertions that restate the Terraform configuration.
mock_provider "aws" {
  mock_resource "aws_wafv2_web_acl" {
    defaults = { arn = "arn:aws:wafv2:us-east-1:123456789012:global/webacl/test/00000000-0000-0000-0000-000000000001" }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:us-east-1:123456789012:log-group:aws-waf-logs-test" }
  }
  mock_data "aws_wafv2_managed_rule_group" {
    defaults = {
      rules = [
        { name = "SizeRestrictions_BODY", action = [] },
        { name = "AnotherManagedRule", action = [] },
      ]
    }
  }
}
variables {
  name  = "test"
  scope = "CLOUDFRONT"
}
run "defaults" {
  command = apply
}
run "count_with_logging" {
  command = apply
  variables {
    count_mode               = true
    sampled_requests_enabled = false
    log_retention_days       = 30
    rate_limit_uri_regex     = "^/(api/|invite/)"
  }
}
run "enforcement_with_override" {
  command = apply
  variables {
    managed_rule_overrides = { AWSManagedRulesCommonRuleSet = ["SizeRestrictions_BODY"] }
    block_anonymous_ips    = true
  }
}
run "reject_unknown_rule" {
  command = plan
  variables {
    managed_rule_overrides = { AWSManagedRulesCommonRuleSet = ["MisspelledRule"] }
  }
  expect_failures = [data.aws_wafv2_managed_rule_group.managed]
}
run "reject_disabled_group" {
  command = plan
  variables {
    managed_rule_overrides = { AWSManagedRulesAnonymousIpList = ["Anything"] }
  }
  expect_failures = [aws_wafv2_web_acl.this]
}
