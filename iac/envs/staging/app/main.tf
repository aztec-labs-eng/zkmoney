# Staging app root — a thin instantiation of modules/backend-tier. Everything
# staging-shaped is an argument here; the resources live in the tier module,
# shared with prod, so a staging plan exercises the exact code prod applies.

module "backend_tier" {
  source = "../../../modules/backend-tier"
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }

  env                   = "staging"
  aws_region            = var.aws_region
  azs                   = var.azs
  service_domain_zone   = var.service_domain_zone
  service_domain_suffix = var.service_domain_suffix

  # Staging shape: cost-optimized — single NAT, single-AZ RDS, Spot allowed
  # (core-backend defaults), buildx cache repo for CI.
  single_nat_gateway     = true
  db_multi_az            = false
  db_instance_class      = "db.t4g.micro"
  create_buildcache_repo = true

  # Staging trusts the CloudFront prefix list alone; prod additionally locks the
  # ALB to its own distributions. Flipping this true is the whole change.
  origin_verify_enabled = false
  waf_description       = "CloudFront WAF - covers every public service: email-registry, paylink, account-service, zkmoney-api"

  # Terraform creates REPLACE shells; validate-staging-secrets.sh gates deploys
  # on them being seeded. Contracts deploy from CI here, so the deploy.ts
  # bundle is declared too.
  create_secret_parameters = true
  declare_deploy_secrets   = true
  declare_mailgun_secrets  = true

  l2_network                   = "testnet"
  address_registry_bucket_name = var.address_registry_bucket_name

  enable_email_registry    = true
  email_registry_image_tag = var.email_registry_image_tag

  account_service_image_tag            = var.account_service_image_tag
  account_service_track_deployed_image = var.account_service_track_deployed_image
  account_service_enabled_services     = var.account_service_enabled_services
  account_service_chain_id             = "11155111" # Sepolia. Unset, config.ts defaults to 31337 (which would also bypass auth).
  # The staging Registry serves *.oxidestaging.eth — fixed per network, like the chain id.
  account_service_ens_domain     = "oxidestaging.eth"
  account_service_x_redirect_uri = var.account_service_x_redirect_uri
  # Reuses the existing staging key already wired into the deployed Registry.
  domain_owner_key_mode = "raw"

  enable_zkmoney_api               = true
  zkmoney_api_image_tag            = var.zkmoney_api_image_tag
  zkmoney_api_track_deployed_image = var.zkmoney_api_track_deployed_image

  enable_paylink                = true
  paylink_get_lambda_zip_path   = var.paylink_get_lambda_zip_path
  paylink_store_lambda_zip_path = var.paylink_store_lambda_zip_path

  enable_config_service      = true
  config_service_bucket_name = var.config_service_bucket_name
}
