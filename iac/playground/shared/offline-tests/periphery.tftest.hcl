mock_provider "aws" {
  override_during = plan
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_resource "aws_acm_certificate" {
    defaults = {
      arn = "arn:aws:acm:eu-west-2:123456789012:certificate/00000000-0000-0000-0000-000000000002"
      domain_validation_options = [{
        domain_name           = "*.plyg.zk.money"
        resource_record_name  = "_a.plyg.zk.money"
        resource_record_type  = "CNAME"
        resource_record_value = "_b.acm-validations.aws."
      }]
    }
  }
  mock_resource "aws_db_instance" {
    defaults = { master_user_secret = [{ secret_arn = "arn:aws:secretsmanager:eu-west-2:123456789012:secret:rds!x" }] }
  }
  mock_resource "aws_ecr_repository" {
    defaults = { repository_url = "123456789012.dkr.ecr.eu-west-2.amazonaws.com/obsidion-plyg" }
  }
  mock_resource "aws_kms_key" {
    defaults = { arn = "arn:aws:kms:eu-west-2:123456789012:key/00000000-0000-0000-0000-000000000000" }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
}

mock_provider "aws" {
  alias           = "us_east_1"
  override_during = plan
  mock_resource "aws_acm_certificate" {
    defaults = { arn = "arn:aws:acm:us-east-1:123456789012:certificate/00000000-0000-0000-0000-000000000001" }
  }
}

mock_provider "random" {}

override_resource {
  target          = module.manifest.aws_s3_bucket.this
  override_during = plan
  values = {
    id                          = "obsidion-plyg-manifest-123456789012"
    arn                         = "arn:aws:s3:::obsidion-plyg-manifest-123456789012"
    bucket_regional_domain_name = "obsidion-plyg-manifest-123456789012.s3.eu-west-2.amazonaws.com"
  }
}

run "shared_foundation" {
  command = plan

  variables {
    aws_account_id = "123456789012"
  }

  assert {
    condition = (
      output.foundation.manifest_origin == "https://cdn.plyg.zk.money" &&
      output.foundation.manifest_bucket == "obsidion-plyg-manifest-123456789012" &&
      output.foundation.catalog_bucket == output.foundation.manifest_bucket &&
      length(output.playground_relayers) == 0 &&
      output.foundation.etherplan.bucket == "obsidion-plyg-etherplan-123456789012" &&
      aws_s3_bucket_public_access_block.etherplan.block_public_policy &&
      aws_s3_bucket_versioning.etherplan.versioning_configuration[0].status == "Enabled" &&
      aws_dynamodb_table.etherplan.point_in_time_recovery[0].enabled &&
      aws_kms_key.etherplan.enable_key_rotation
    )
    error_message = "Only the manifest and catalog should share a versioned backing store; Etherplan must stay separate and private."
  }
}

run "separate_relayer_slots" {
  command = plan

  variables {
    aws_account_id = "123456789012"
    playground_relayers = {
      shared-42 = {
        rollup_version = "42"
        portal         = "0x1111111111111111111111111111111111111111"
        manifest_url   = "https://cdn.plyg.zk.money/manifest/v6/playgrounds/rollups/42/releases.json"
        image_digest   = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      }
      dedicated-alpha = {
        rollup_version = "42"
        portal         = "0x1111111111111111111111111111111111111111"
        manifest_url   = "https://cdn.plyg.zk.money/manifest/v6/plyg-alpha/revisions/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.json"
        image_digest   = "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
      }
    }
  }

  assert {
    condition = (
      output.playground_relayers["shared-42"].release_parameter_name == "/obsidion/plyg/relayer/shared-42/release" &&
      output.playground_relayers["dedicated-alpha"].release_parameter_name == "/obsidion/plyg/relayer/dedicated-alpha/release" &&
      output.playground_relayers["shared-42"].image_uri != output.playground_relayers["dedicated-alpha"].image_uri &&
      toset(keys(output.playground_relayers["shared-42"].secret_arns)) == toset(["l1-private-key", "l1-rpc-url", "aztec-node"])
    )
    error_message = "Shared and dedicated hosts must have separate releases and use their own runtime secrets."
  }
}
