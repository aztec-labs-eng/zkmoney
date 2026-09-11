mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_data "aws_region" {
    defaults = { region = "eu-west-2" }
  }
}

variables {
  region                = "eu-west-2"
  host                  = "cloud-console.example.com"
  zone_id               = "Z123456789"
  vpc_id                = "vpc-12345678"
  public_subnet_ids     = ["subnet-11111111", "subnet-22222222"]
  private_subnet_ids    = ["subnet-33333333", "subnet-44444444"]
  alb_certificate_arn   = "arn:aws:acm:eu-west-2:123456789012:certificate/00000000-0000-0000-0000-000000000001"
  edge_certificate_arn  = "arn:aws:acm:us-east-1:123456789012:certificate/00000000-0000-0000-0000-000000000002"
  image_tag             = "fixture-commit"
  origin_verify_secret  = "fixture-origin-secret-at-least-32-characters"
  kms_key_arns          = ["arn:aws:kms:eu-west-2:123456789012:key/00000000-0000-0000-0000-000000000003"]
  database_cidrs        = ["10.42.1.0/24"]
  reader_parameter_arns = ["arn:aws:ssm:eu-west-2:123456789012:parameter/cloud-console-readers/staging"]
  deployment_ready      = false
}

run "bootstrap_plan" {
  command = plan
  assert {
    condition     = module.cloud_console.url == "https://cloud-console.example.com"
    error_message = "One host must serve every configured environment."
  }
}

run "reject_unbounded_replica_budget" {
  command = plan
  variables { replicas = 4 }
  expect_failures = [var.replicas]
}

run "reject_empty_origin_gate" {
  command = plan
  variables { origin_verify_secret = "" }
  expect_failures = [var.origin_verify_secret]
}
