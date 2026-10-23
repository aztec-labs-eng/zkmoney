mock_provider "aws" {
  override_during = plan
  mock_data "aws_caller_identity" { defaults = { account_id = "537528034684" } }
  mock_data "aws_partition" { defaults = { partition = "aws" } }
  mock_data "aws_region" { defaults = { region = "eu-west-2", name = "eu-west-2" } }
  mock_data "aws_iam_policy_document" { defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" } }
  mock_resource "aws_acm_certificate" {
    defaults = {
      arn                       = "arn:aws:acm:eu-west-2:537528034684:certificate/11111111-1111-1111-1111-111111111111"
      domain_validation_options = [{ domain_name = "*.migr-a.playground.zk.money", resource_record_name = "_mock.migr-a.playground.zk.money", resource_record_type = "CNAME", resource_record_value = "validation.example.com" }]
    }
  }
  mock_resource "aws_acm_certificate_validation" { defaults = { certificate_arn = "arn:aws:acm:eu-west-2:537528034684:certificate/11111111-1111-1111-1111-111111111111" } }
}
mock_provider "aws" {
  alias           = "us_east_1"
  override_during = plan
  mock_data "aws_caller_identity" { defaults = { account_id = "537528034684" } }
  mock_data "aws_partition" { defaults = { partition = "aws" } }
  mock_data "aws_region" { defaults = { region = "us-east-1", name = "us-east-1" } }
  mock_data "aws_iam_policy_document" { defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" } }
  mock_resource "aws_acm_certificate" {
    defaults = {
      arn                       = "arn:aws:acm:us-east-1:537528034684:certificate/11111111-1111-1111-1111-111111111111"
      domain_validation_options = [{ domain_name = "*.migr-a.playground.zk.money", resource_record_name = "_mock.migr-a.playground.zk.money", resource_record_type = "CNAME", resource_record_value = "validation.example.com" }]
    }
  }
  mock_resource "aws_acm_certificate_validation" { defaults = { certificate_arn = "arn:aws:acm:us-east-1:537528034684:certificate/11111111-1111-1111-1111-111111111111" } }
}
mock_provider "random" {}

override_data {
  target = data.aws_ssm_parameter.foundation
  values = { value = file("installation-tests/foundation.json") }
}

variables {
  aws_account_id                       = "537528034684"
  installation                         = "migr-a"
  installation_listener_priority       = 1000
  profile_generation                   = "v5"
  account_service_track_deployed_image = false
  oidc_jwk_cron_track_deployed_image   = false
  zkmoney_api_track_deployed_image     = false
}

run "v5_installation" {
  command = plan
  assert {
    condition     = module.app_tier.ecs_cluster_name == "obsidion-plyg" && output.ecr_url == "537528034684.dkr.ecr.eu-west-2.amazonaws.com/obsidion-plyg"
    error_message = "The installation must reuse the environment cluster."
  }
  assert {
    condition     = output.secret_path_prefixes["account-service"] == "/obsidion/plyg/deployments/migr-a/account-service/"
    error_message = "Runtime secrets must stay within this installation."
  }
  assert {
    condition     = aws_ssm_parameter.fact["deploy/state-bucket"].name == "/obsidion/plyg/deployments/migr-a/facts/deploy/state-bucket"
    error_message = "Facts must be installation scoped."
  }
}

run "v6_same_installation" {
  command = plan
  variables { profile_generation = "v6" }
  assert {
    condition     = output.secret_path_prefixes == run.v5_installation.secret_path_prefixes && output.alb_dns_name == run.v5_installation.alb_dns_name && output.rds_endpoint == run.v5_installation.rds_endpoint
    error_message = "Changing generations must preserve the installation and shared foundation."
  }
}

override_module {
  target  = module.app_tier.module.waf_cloudfront
  outputs = { web_acl_arn = "arn:aws:wafv2:us-east-1:537528034684:global/webacl/mock/11111111-1111-1111-1111-111111111111", log_group_name = "mock" }
}
override_module {
  target  = module.app_tier.module.waf_web_wallet
  outputs = { web_acl_arn = "arn:aws:wafv2:us-east-1:537528034684:global/webacl/mock/11111111-1111-1111-1111-111111111111", log_group_name = "mock" }
}

run "sibling_installation" {
  command = plan
  variables {
    installation                   = "migr-b"
    installation_listener_priority = 1002
  }
  assert {
    condition     = output.secret_path_prefixes["account-service"] == "/obsidion/plyg/deployments/migr-b/account-service/" && output.secret_path_prefixes != run.v5_installation.secret_path_prefixes && output.alb_dns_name == run.v5_installation.alb_dns_name
    error_message = "Sibling installations must have independent workloads on the same foundation."
  }
}

run "maximum_length_installation" {
  command = plan
  variables { installation = "abcdefgh" }
  assert {
    condition     = module.app_tier.web_wallet_proxy_function == "obsidion-plyg-abcdefgh-web-wallet-svc-proxy" && length("${module.app_tier.web_wallet_proxy_function}-lambda") <= 64
    error_message = "The longest accepted installation must fit the proxy IAM role limit."
  }
  assert {
    condition     = output.secret_path_prefixes["account-service"] == "/obsidion/plyg/deployments/abcdefgh/account-service/"
    error_message = "Secret namespaces must consistently use plyg."
  }
}

run "reject_nine_character_installation" {
  command = plan
  variables { installation = "abcdefghi" }
  expect_failures = [var.installation]
}
