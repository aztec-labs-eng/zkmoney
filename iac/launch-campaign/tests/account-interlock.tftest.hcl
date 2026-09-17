mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
  mock_data "aws_availability_zones" {
    defaults = { names = ["us-east-1a", "us-east-1b"] }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_data "aws_partition" {
    defaults = { partition = "aws" }
  }
}
mock_provider "aws" {
  alias = "us_east_1"
  mock_data "aws_wafv2_managed_rule_group" {
    defaults = { rules = [{ name = "SizeRestrictions_BODY" }] }
  }
}

variables {
  environment    = "staging"
  api_domain     = ""
  cdn_domain     = ""
  site_domain    = ""
  web_domain     = ""
  preview_domain = ""
  invite_domain  = ""
}

run "matching_account" {
  command = plan
  variables { expected_account_ids = { staging = "123456789012" } }
}

run "no_expected_id_skips" {
  command = plan
  variables { expected_account_ids = { prod = "478111025638" } }
}

run "null_expected_id_skips" {
  command = plan
  variables { expected_account_ids = { staging = null } }
}

run "mismatched_account_refused" {
  command = plan
  variables { expected_account_ids = { staging = "482881544723" } }
  expect_failures = [data.aws_caller_identity.current]
}

run "empty_expected_id_refused" {
  command = plan
  variables { expected_account_ids = { staging = "" } }
  expect_failures = [data.aws_caller_identity.current]
}
