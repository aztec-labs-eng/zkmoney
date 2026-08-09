# A thin instantiation of modules/backend-tier — the same code as staging, prod-shaped inputs.

module "backend_tier" {
  source = "../../../modules/backend-tier"
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }

  env        = "prod"
  aws_region = var.aws_region
  azs        = ["${var.aws_region}a", "${var.aws_region}b"]
  # Prod is the apex, not a delegated subzone, so suffix == zone.
  service_domain_zone   = var.service_domain_zone
  service_domain_suffix = var.service_domain_zone
  publish_dns           = var.publish_dns

  # Prod shape — revisit under real load.
  single_nat_gateway = false # one NAT per AZ (HA; ~$32/mo more than single)
  db_multi_az        = true  # synchronous standby in the 2nd AZ
  db_instance_class  = "db.t4g.small"

  ecs_enable_fargate_spot = false
  # Long account-service onboarding/proving (default 60); keep >= CloudFront origin_read_timeout.
  alb_idle_timeout_seconds = 180
  # No build cache — prod images are from-scratch, deterministic.
  create_buildcache_repo = false

  origin_verify_enabled = true
  waf_description       = "CloudFront WAF - covers every public prod service"

  # Prod secret values are NEVER managed by Terraform: the seeder and rds-bootstrap.sh create every
  # parameter out-of-band, so no value enters TF state. The declared bundles only compute the ARN
  # patterns for task-role IAM.
  create_secret_parameters = false
  declare_deploy_secrets   = false

  l2_network                   = "mainnet"
  address_registry_bucket_name = var.address_registry_bucket_name

  # Deferred from the initial prod launch — re-enable per iac/docs/prod-deploy-runbook.md.
  enable_oidc_jwk_cron = false

  account_service_image_tag            = var.account_service_image_tag
  account_service_track_deployed_image = var.account_service_track_deployed_image
  oidc_jwk_cron_track_deployed_image   = var.oidc_jwk_cron_track_deployed_image
  account_service_enabled_services     = var.account_service_enabled_services
  account_service_chain_id             = "1" # Ethereum mainnet — flip to 11155111 for prod-on-testnet
  # No browser onboarding on prod: ens_domain stays null, so the xauth env trio and the
  # x-obsidion-session edge headers are omitted.
  # Long onboarding/proving requests exceed the 30s default; 120 is this account's current
  # "Response timeout per origin" quota (AWS max 180 by increase).
  account_service_origin_read_timeout = 120
  # The domainOwner lives in KMS (BYOK); no raw keys in prod.
  domain_owner_key_mode = "kms"

  # Not mirrored from staging.
  enable_zkmoney_api    = false
  enable_paylink        = false
  enable_config_service = false
}
