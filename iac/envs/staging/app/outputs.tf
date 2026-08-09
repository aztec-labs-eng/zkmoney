# Re-exports from module.backend_tier — names kept stable for CI and the
# runbooks' `terraform output` steps.

output "address_registry_distribution_domain" {
  description = "Public CDN domain for addresses/<version>.json."
  value       = module.backend_tier.address_registry_distribution_domain
}

output "secret_path_prefixes" {
  description = "Map of service to SSM path prefix containing all of that service's parameters."
  value       = module.backend_tier.secret_path_prefixes
}

output "alb_dns_name" {
  description = "Internal ALB DNS. Origin for every CloudFront distribution; no public Route53 records point here directly. Kept for ad-hoc diagnostics (curl from inside the VPC, e.g. via the bastion)."
  value       = module.backend_tier.alb_dns_name
}

output "rds_master_secret_arn" {
  description = "Used by the per-service DB bootstrap step."
  value       = module.backend_tier.rds_master_secret_arn
}

output "ecr_url" {
  description = "Shared per-tier ECR repo. Push images with the convention <service>-<sha>."
  value       = module.backend_tier.ecr_url
}

output "bastion_instance_id" {
  description = "Connect via `aws ssm start-session --target <id>` to run rds-bootstrap.sh or ad-hoc psql."
  value       = module.backend_tier.bastion_instance_id
}

output "rds_endpoint" {
  description = "Used by rds-bootstrap.sh."
  value       = module.backend_tier.rds_endpoint
}

output "email_registry_jwk_cron_log_group" {
  description = "CloudWatch log group for the JWK cron worker."
  value       = module.backend_tier.email_registry_jwk_cron_log_group
}

output "waf_cloudfront_acl_arn" {
  description = "Single CloudFront-scoped WAF covers every public service. The regional waf_alb was retired when the public services moved behind CloudFront."
  value       = module.backend_tier.waf_cloudfront_acl_arn
}

output "email_registry_cloudfront_domain" {
  description = "Public CDN domain for email-registry. The email-registry.<service_domain_suffix> Route53 ALIAS points here automatically."
  value       = module.backend_tier.email_registry_cloudfront_domain
}

output "service_cloudfront_distribution_ids" {
  description = "Map of public service → CloudFront distribution ID. Use for invalidations (`aws cloudfront create-invalidation --distribution-id ...`)."
  value       = module.backend_tier.service_cloudfront_distribution_ids
}

output "account_service_cloudfront_domain" {
  description = "Public CDN domain for account-service. The `account.<service_domain_suffix>` Route53 ALIAS points here automatically."
  value       = module.backend_tier.account_service_cloudfront_domain
}

output "paylink_table_name" {
  value = module.backend_tier.paylink_table_name
}

output "paylink_api_endpoint" {
  description = "Direct API Gateway endpoint (CloudFront-fronted in production traffic)."
  value       = module.backend_tier.paylink_api_endpoint
}

output "paylink_cloudfront_domain" {
  description = "Public CDN domain for paylink. The `paylink.<service_domain_suffix>` Route53 ALIAS points here automatically."
  value       = module.backend_tier.paylink_cloudfront_domain
}

output "config_service_bucket" {
  description = "Config-service S3 bucket — the publish CLI uploads profiles/*.json here."
  value       = module.backend_tier.config_service_bucket
}

output "config_service_distribution_id" {
  description = "CloudFront distribution ID — the publish CLI invalidates profile paths here."
  value       = module.backend_tier.config_service_distribution_id
}

output "config_service_profiles_base_url" {
  description = "Base URL for baked profile pointers (raw CloudFront domain; also reachable at https://config.<zone>/profiles/)."
  value       = module.backend_tier.config_service_profiles_base_url
}
