variable "deployment" {
  type = string
  validation {
    condition     = can(regex("^[a-z]([a-z0-9-]{0,6}[a-z0-9])?$", var.deployment))
    error_message = "Deployment must be a lowercase slug of at most 8 characters."
  }
}
variable "profile_generation" {
  type = string
  validation {
    condition     = contains(["v5", "v6"], var.profile_generation)
    error_message = "Generation must be v5 or v6."
  }
}
variable "deployment_listener_priority" { type = number }
variable "account_service_track_deployed_image" { default = true }
variable "oidc_jwk_cron_track_deployed_image" { default = true }
variable "zkmoney_api_track_deployed_image" { default = true }
data "aws_ssm_parameter" "foundation" {
  name            = "/obsidion/plyg/facts/foundation"
  with_decryption = false
}
locals {
  domain = "${var.deployment}.plyg.zk.money"
  prefix = "/obsidion/plyg/deployments/${var.deployment}"
}
module "app_tier" {
  source                               = "../../modules/app-tier"
  providers                            = { aws = aws, aws.us_east_1 = aws.us_east_1 }
  single_nat_gateway                   = true
  db_multi_az                          = false
  db_apply_immediately                 = false
  db_instance_class                    = "db.t4g.micro"
  create_buildcache_repo               = false
  waf_description                      = "Playground deployment backend"
  backend_waf_log_retention_days       = 7
  backend_geo_enforce                  = false
  web_wallet_geo_enforce               = false
  account_service_image_tag            = "latest"
  account_service_enabled_services     = "domain"
  observability_enabled                = false
  waf_enabled                          = false
  account_service_memory               = 1024
  account_service_cpu                  = 512
  account_service_autoscale            = { min = 1, max = 1, target_cpu = 60, cpu_policy_enabled = false }
  zkmoney_api_cpu                      = 256
  zkmoney_api_memory                   = 512
  zkmoney_api_autoscale                = { min = 1, max = 1, target_cpu = 60 }
  env                                  = "playground"
  deployment                           = var.deployment
  foundation                           = jsondecode(nonsensitive(data.aws_ssm_parameter.foundation.value))
  dns_zone_name                        = "plyg.zk.money"
  service_domain_zone                  = local.domain
  service_domain_suffix                = local.domain
  listener_priority                    = var.deployment_listener_priority
  aws_region                           = var.aws_region
  azs                                  = ["${var.aws_region}a", "${var.aws_region}b"]
  origin_verify_enabled                = true
  l2_network                           = "testnet"
  account_service_chain_id             = "11155111"
  address_registry_bucket_name         = "obsidion-plyg-${var.deployment}-address-registry"
  enable_oidc_jwk_cron                 = false
  enable_zkmoney_api                   = false
  enable_config_service                = true
  web_wallet_proxy_lambda_zip_path     = "../../scripts/lambda-stub.zip"
  enable_web_wallet                    = true
  web_wallet_basic_auth_required       = false
  enable_web_wallet_previews           = false
  account_service_test_mode            = true
  domain_owner_key_mode                = "raw"
  enable_account_service_profile       = true
  config_profile_generation            = var.profile_generation
  config_expected_profile_id           = "plyg-${var.deployment}-${var.profile_generation}"
  account_service_track_deployed_image = var.account_service_track_deployed_image
  oidc_jwk_cron_track_deployed_image   = var.oidc_jwk_cron_track_deployed_image
  zkmoney_api_track_deployed_image     = var.zkmoney_api_track_deployed_image
}
