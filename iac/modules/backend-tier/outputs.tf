# Everything the env roots re-export. Outputs for disabled services are null.

# ─── Foundation ──────────────────────────────────────────────────────────────

output "alb_dns_name" {
  description = "Internal ALB DNS. Origin for every CloudFront distribution; no public Route53 records point here directly. Kept for ad-hoc diagnostics (curl from inside the VPC, e.g. via the bastion)."
  value       = module.core.alb_dns_name
}

output "rds_master_secret_arn" {
  description = "Used by the per-service DB bootstrap step."
  value       = module.core.rds_master_secret_arn
}

output "rds_endpoint" {
  description = "Used by rds-bootstrap.sh."
  value       = module.core.rds_endpoint
}

output "rds_port" {
  value = module.core.rds_port
}

output "ecr_url" {
  description = "Shared per-tier ECR repo. Push images with the convention <service>-<sha>."
  value       = module.ecr.url
}

output "bastion_instance_id" {
  description = "Connect via `aws ssm start-session --target <id>` to run rds-bootstrap.sh or ad-hoc psql."
  value       = module.bastion.instance_id
}

output "waf_cloudfront_acl_arn" {
  description = "Single CloudFront-scoped WAF covers every public service."
  value       = module.waf_cloudfront.web_acl_arn
}

output "secret_path_prefixes" {
  description = "Map of service to SSM path prefix containing all of that service's parameters."
  value       = { for k, m in module.secrets : k => m.path_prefix }
}

# ─── Address registry ────────────────────────────────────────────────────────

output "address_registry_bucket" {
  description = "Address-registry S3 bucket — the contract-deploy workflow uploads addresses/*.json here."
  value       = module.address_registry.bucket_id
}

output "address_registry_url" {
  description = "ADDRESS_REGISTRY_URL for services (raw CloudFront domain; also reachable at https://addresses.<zone>/)."
  value       = "https://${module.address_registry.distribution_domain}/addresses/latest.json"
}

output "address_registry_distribution_domain" {
  description = "Public CDN domain for addresses/<version>.json."
  value       = module.address_registry.distribution_domain
}

output "address_registry_distribution_id" {
  description = "CloudFront distribution ID — for cache invalidations after publishing addresses."
  value       = module.address_registry.distribution_id
}

# ─── Services ────────────────────────────────────────────────────────────────

output "service_cloudfront_distribution_ids" {
  description = "Map of public service → CloudFront distribution ID. Use for invalidations (`aws cloudfront create-invalidation --distribution-id ...`)."
  value = merge(
    {
      "addresses"       = module.address_registry.distribution_id
      "account-service" = module.account_service_cloudfront.distribution_id
    },
    var.enable_paylink ? { "paylink" = module.paylink[0].distribution_id } : {},
  )
}

output "account_service_cloudfront_domain" {
  description = "Public CDN domain for account-service. The `account.<service_domain_suffix>` Route53 ALIAS points here automatically."
  value       = module.account_service_cloudfront.distribution_domain
}

output "domain_owner_key_arn" {
  description = "KMS ARN of the account-service domainOwner (BYOK). null on raw-key tiers."
  value       = one(module.account_service_domain_owner[*].key_arn)
}

output "domain_owner_alias" {
  value = one(module.account_service_domain_owner[*].alias)
}

output "oidc_jwk_cron_log_group" {
  description = "CloudWatch log group for the JWK cron worker."
  value       = one(module.oidc_jwk_cron[*].log_group_name)
}

output "paylink_table_name" {
  value = one(module.paylink[*].table_name)
}

output "paylink_api_endpoint" {
  description = "Direct API Gateway endpoint (CloudFront-fronted in production traffic)."
  value       = one(module.paylink[*].api_endpoint)
}

output "paylink_cloudfront_domain" {
  description = "Public CDN domain for paylink. The `paylink.<service_domain_suffix>` Route53 ALIAS points here automatically."
  value       = one(module.paylink[*].distribution_domain)
}

output "config_service_bucket" {
  description = "Config-service S3 bucket — the publish CLI uploads profiles/*.json here."
  value       = one(module.config_service[*].bucket_id)
}

output "config_service_distribution_id" {
  description = "CloudFront distribution ID — the publish CLI invalidates profile paths here."
  value       = one(module.config_service[*].distribution_id)
}

output "config_service_profiles_base_url" {
  description = "Base URL for baked profile pointers (raw CloudFront domain; also reachable at https://config.<zone>/profiles/)."
  value       = one(module.config_service[*].profiles_base_url)
}

output "desktop_downloads_bucket" {
  description = "Desktop download S3 bucket — the release-publish workflow uploads desktop/** here."
  value       = one(module.desktop_downloads[*].bucket_id)
}

output "desktop_downloads_distribution_id" {
  description = "CloudFront distribution ID — the release-publish workflow invalidates /desktop/latest* here, and it is the value to feed back into accounts/prod's desktop_downloads_distribution_id."
  value       = one(module.desktop_downloads[*].distribution_id)
}

output "desktop_downloads_base_url" {
  description = "Base URL for installer links and electron-updater feeds (https://dl.<zone>/desktop, no trailing slash)."
  value       = one(module.desktop_downloads[*].downloads_base_url)
}
