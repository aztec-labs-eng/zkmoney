# Re-exports from module.app_tier — names kept stable for CI and the runbooks'
# `terraform output` steps. Union of both tiers: outputs for services an environment
# doesn't run are null there. (The prod deploy role's oidc_role_arn lives in
# iac/accounts/prod/deploy-role.tf.)

output "deploy_state_bucket" {
  description = "Private bucket holding the contracts deploy's bridge-claim resume state."
  value       = module.app_tier.deploy_state_bucket
}

output "secret_path_prefixes" {
  description = "Map of service to SSM path prefix containing all of that service's parameters."
  value       = module.app_tier.secret_path_prefixes
}

output "alb_dns_name" {
  description = "Internal ALB DNS. Origin for every CloudFront distribution; no public Route53 records point here directly. Kept for ad-hoc diagnostics (curl from inside the VPC, e.g. via the bastion)."
  value       = module.app_tier.alb_dns_name
}

output "rds_master_secret_arn" {
  description = "Used by the per-service DB bootstrap step (rds-bootstrap.sh)."
  value       = module.app_tier.rds_master_secret_arn
}

output "rds_endpoint" {
  description = "Used by rds-bootstrap.sh."
  value       = module.app_tier.rds_endpoint
}

output "rds_port" {
  value = module.app_tier.rds_port
}

output "ecr_url" {
  description = "Shared per-tier ECR repo. Push images with the convention <service>-<sha>."
  value       = module.app_tier.ecr_url
}

output "bastion_instance_id" {
  description = "Connect via `aws ssm start-session --target <id>` to run rds-bootstrap.sh or ad-hoc psql."
  value       = module.app_tier.bastion_instance_id
}

output "oidc_jwk_cron_log_group" {
  description = "CloudWatch log group for the JWK cron worker."
  value       = module.app_tier.oidc_jwk_cron_log_group
}

output "backend_waf_web_acl_arn" {
  description = "Shared backend CloudFront WAF ACL attached to account-service and zkmoney-api."
  value       = module.app_tier.backend_waf_web_acl_arn
}

output "backend_waf_log_group_name" {
  description = "CloudWatch log group receiving redacted shared-backend WAF logs."
  value       = module.app_tier.backend_waf_log_group_name
}

output "web_wallet_waf_web_acl_arn" {
  description = "Dedicated CloudFront WAF ACL attached to the canonical web wallet; null when the wallet is disabled."
  value       = module.app_tier.web_wallet_waf_web_acl_arn
}

output "web_wallet_waf_log_group_name" {
  description = "CloudWatch log group receiving redacted wallet WAF logs; null when the wallet is disabled."
  value       = module.app_tier.web_wallet_waf_log_group_name
}

output "waf_cloudfront_acl_arn" {
  description = "Deprecated alias for backend_waf_web_acl_arn."
  value       = module.app_tier.backend_waf_web_acl_arn
}

output "service_cloudfront_distribution_ids" {
  description = "Map of public service → CloudFront distribution ID. Use for invalidations (`aws cloudfront create-invalidation --distribution-id ...`)."
  value       = module.app_tier.service_cloudfront_distribution_ids
}

output "account_service_cloudfront_domain" {
  description = "Public CDN domain for account-service. The `account.<service_domain_suffix>` Route53 ALIAS points here automatically."
  value       = module.app_tier.account_service_cloudfront_domain
}

# null on staging (raw-key domainOwner).
output "domain_owner_key_arn" {
  description = "KMS ARN of the account-service domainOwner (AWS-managed)."
  value       = module.app_tier.domain_owner_key_arn
}

output "domain_owner_alias" {
  value = module.app_tier.domain_owner_alias
}

output "config_service_bucket" {
  description = "Config-service S3 bucket — the deploy publishes profiles/<generation>/<version>.json + current.json here."
  value       = module.app_tier.config_service_bucket
}

output "config_service_distribution_id" {
  description = "CloudFront distribution ID — the publish CLI invalidates profile paths here."
  value       = module.app_tier.config_service_distribution_id
}

output "config_service_profiles_base_url" {
  description = "Base URL for baked profile pointers (raw CloudFront domain; also reachable at https://cdn.<zone>/profiles/)."
  value       = module.app_tier.config_service_profiles_base_url
}

output "observability_alert_topic_arn" {
  description = "Encrypted SNS topic receiving regional backend alarms."
  value       = module.app_tier.observability_alert_topic_arn
}

output "observability_dashboard_name" {
  description = "CloudWatch operations dashboard for this app tier."
  value       = module.app_tier.observability_dashboard_name
}

output "edge_alert_topic_arn" {
  description = "Encrypted SNS topic receiving us-east-1 CloudFront alarms."
  value       = module.app_tier.edge_alert_topic_arn
}

output "web_wallet_prod_preview_auth_kvs_arn" {
  description = "KeyValueStore of the prod-backed preview host: write its preview-basic-auth key here (a credential distinct from the tier's). Null on prod."
  value       = module.app_tier.web_wallet_prod_preview_auth_kvs_arn
}

output "tag_redirect_distribution_id" {
  description = "Wildcard tag-redirect CloudFront distribution ID — null outside prod."
  value       = module.app_tier.tag_redirect_distribution_id
}

output "tag_redirect_distribution_domain" {
  description = "Wildcard tag-redirect CloudFront domain — null outside prod."
  value       = module.app_tier.tag_redirect_distribution_domain
}

output "cloud_console_reader" {
  description = "cloud-console reader role, parameter, key and console registry fields. Null while this tier has no reader."
  value       = module.app_tier.cloud_console_reader
}
