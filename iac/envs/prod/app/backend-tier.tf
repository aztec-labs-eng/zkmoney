# Prod app root — a thin instantiation of modules/backend-tier, same code as
# staging with prod-shaped inputs. Run with prod-account credentials
# (AWS_PROFILE or var.aws_profile).

module "backend_tier" {
  source = "../../../modules/backend-tier"
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }

  env        = "prod"
  aws_region = var.aws_region
  azs        = ["${var.aws_region}a", "${var.aws_region}b"]
  # The zk.money zone lives in the prod account (managed by iac/envs/prod/core;
  # prod is the apex, not a delegated subzone). Services live at <name>.zk.money,
  # so suffix == zone.
  service_domain_zone   = var.service_domain_zone
  service_domain_suffix = var.service_domain_zone
  publish_dns           = var.publish_dns

  # Prod shape (vs staging's cost-optimized defaults). Revisit under real load.
  single_nat_gateway = false          # one NAT per AZ (HA; ~$32/mo more than single)
  db_multi_az        = true           # synchronous standby in the 2nd AZ
  db_instance_class  = "db.t4g.small" # bump from micro
  # Prod services pin on-demand FARGATE.
  ecs_enable_fargate_spot = false
  # Long account-service onboarding/proving (default 60); keep >= CloudFront origin_read_timeout.
  alb_idle_timeout_seconds = 180
  # No build cache — prod images are from-scratch, deterministic.
  create_buildcache_repo = false

  origin_verify_enabled = true
  waf_description       = "CloudFront WAF - covers every public prod service"

  # Prod holds high-value secrets (admin key, Pimlico credential), so the values
  # are NEVER managed by Terraform: no shells are created, the seeder
  # (iac/scripts/seed-prod-secrets.sh) and rds-bootstrap.sh create every
  # parameter out-of-band, and no secret value ever enters TF state. The
  # declared bundles only compute the ARN patterns for task-role IAM.
  create_secret_parameters = false
  declare_deploy_secrets   = false
  declare_mailgun_secrets  = false

  l2_network                   = "mainnet"
  address_registry_bucket_name = var.address_registry_bucket_name

  # DEFERRED (2026-07-14): email-registry is not part of the initial prod launch;
  # account-service ships first. Re-enable per the runbook's "Re-enabling
  # deferred services" section (iac/docs/prod-deploy-runbook.md).
  enable_email_registry = false

  account_service_image_tag            = var.account_service_image_tag
  account_service_track_deployed_image = var.account_service_track_deployed_image
  account_service_enabled_services     = var.account_service_enabled_services
  account_service_chain_id             = "1" # Ethereum mainnet — flip to 11155111 for prod-on-testnet
  # No browser onboarding on prod yet: ens_domain stays null, so the xauth env
  # trio and the x-obsidion-session edge headers are omitted.
  # Long onboarding/proving requests exceed the 30s default. 120 = the current
  # "Response timeout per origin" quota in this account; request an increase (AWS max 180) for more.
  account_service_origin_read_timeout = 120
  # The domainOwner lives in KMS (BYOK); no raw keys in prod.
  domain_owner_key_mode = "kms"

  # Staging's serverless paylink stack, analytics ingest, and config service are
  # not mirrored here yet.
  enable_zkmoney_api    = false
  enable_paylink        = false
  enable_config_service = false
}
