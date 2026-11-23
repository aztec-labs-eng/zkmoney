# Everything the env roots re-export. Outputs for disabled services are null.

# ─── Foundation ──────────────────────────────────────────────────────────────

output "alb_dns_name" {
  description = "Internal ALB DNS. Origin for every CloudFront distribution; no public Route53 records point here directly. Kept for ad-hoc diagnostics (curl from inside the VPC, e.g. via the bastion)."
  value       = local.core.alb_dns_name
}

output "rds_master_secret_arn" {
  description = "Used by the per-service DB bootstrap step."
  value       = local.core.rds_master_secret_arn
}

output "rds_endpoint" {
  description = "Used by rds-bootstrap.sh."
  value       = local.core.rds_endpoint
}

output "rds_port" {
  value = local.core.rds_port
}

output "ecr_url" {
  description = "Shared per-tier ECR repo. Push images with the convention <service>-<sha>."
  value       = local.ecr_url
}

output "ecs_cluster_name" {
  description = "The tier's ECS cluster — roll tooling resolves it from the facts bus."
  value       = local.core.ecs_cluster_name
}

output "buildcache_url" {
  description = "Registry buildcache repo, null on tiers that build from scratch. Its presence is what enables caching."
  value       = local.buildcache_url
}

output "backend_services" {
  description = "The ECS services this tier runs, so deploy tooling asks Terraform rather than keeping its own list."
  value = sort(compact([
    "account-service",
    var.enable_zkmoney_api ? "zkmoney-api" : "",
    var.enable_ohttp_gateway ? "ohttp-gateway" : "",
  ]))
}

output "bastion_instance_id" {
  description = "Connect via `aws ssm start-session --target <id>` to run rds-bootstrap.sh or ad-hoc psql."
  value       = local.bastion_instance_id
}

output "backend_waf_web_acl_arn" {
  description = "Shared backend CloudFront WAF ACL attached to account-service and zkmoney-api."
  value       = one(module.waf_cloudfront[*].web_acl_arn)
}

output "backend_waf_log_group_name" {
  description = "CloudWatch log group receiving redacted shared-backend WAF logs."
  value       = one(module.waf_cloudfront[*].log_group_name)
}

output "web_wallet_waf_web_acl_arn" {
  description = "Dedicated CloudFront WAF ACL attached to the canonical web wallet; null when the wallet is disabled."
  value       = one(module.waf_web_wallet[*].web_acl_arn)
}

output "web_wallet_waf_log_group_name" {
  description = "CloudWatch log group receiving redacted wallet WAF logs; null when the wallet is disabled."
  value       = one(module.waf_web_wallet[*].log_group_name)
}

output "waf_cloudfront_acl_arn" {
  description = "Deprecated alias for backend_waf_web_acl_arn."
  value       = one(module.waf_cloudfront[*].web_acl_arn)
}

output "secret_path_prefixes" {
  description = "Map of service to SSM path prefix containing all of that service's parameters."
  value       = { for k, m in module.secrets : k => m.path_prefix }
}

output "observability_alert_topic_arn" {
  description = "Encrypted SNS topic receiving regional backend alarms; null when observability is disabled."
  value       = one(module.observability[*].alert_topic_arn)
}

output "observability_dashboard_name" {
  description = "CloudWatch operations dashboard; null when observability is disabled."
  value       = one(module.observability[*].dashboard_name)
}

output "edge_alert_topic_arn" {
  description = "Encrypted SNS topic receiving us-east-1 CloudFront alarms; null when observability is disabled."
  value       = one(module.edge_observability[*].alert_topic_arn)
}

# ─── Deploy state ────────────────────────────────────────────────────────────

output "deploy_state_bucket" {
  description = "Private bucket holding the contracts deploy's bridge-claim resume state (<network>/state.json, <network>/passwordFpcBootstrap.json)."
  value       = aws_s3_bucket.deploy_state.id
}

# ─── Services ────────────────────────────────────────────────────────────────

output "service_cloudfront_distribution_ids" {
  description = "Map of public service → CloudFront distribution ID. Use for invalidations (`aws cloudfront create-invalidation --distribution-id ...`)."
  value = {
    "addresses"       = module.address_registry.distribution_id
    "account-service" = module.account_service_cloudfront.distribution_id
  }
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

output "config_service_bucket" {
  description = "Config-service S3 bucket — the deploy publishes profiles/<generation>/<version>.json + current.json here."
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

output "web_wallet_bucket" {
  description = "Web-wallet S3 bucket — deployctl web deploy syncs the built bundle here."
  value       = one(module.web_wallet[*].bucket_id)
}

output "web_wallet_distribution_id" {
  description = "Web-wallet CloudFront distribution ID — the publish script invalidates here."
  value       = one(module.web_wallet[*].distribution_id)
}

output "web_wallet_preview_distribution_id" {
  description = "Shared PR-preview CloudFront distribution ID — null when previews are disabled."
  value       = one(module.web_wallet[*].preview_distribution_id)
}

output "tag_redirect_distribution_id" {
  description = "Wildcard tag-redirect CloudFront distribution ID — null when disabled."
  value       = one(aws_cloudfront_distribution.tag_redirect[*].id)
}

output "tag_redirect_distribution_domain" {
  description = "Wildcard tag-redirect CloudFront domain — null when disabled."
  value       = one(aws_cloudfront_distribution.tag_redirect[*].domain_name)
}

output "web_wallet_prod_preview_bucket" {
  description = "Bucket of the prod-backed preview host — null when the tier hosts none."
  value       = one(module.web_wallet_prod_previews[*].bucket_id)
}

output "web_wallet_prod_preview_distribution_id" {
  description = "CloudFront distribution ID of the prod-backed preview host — null when the tier hosts none."
  value       = one(module.web_wallet_prod_previews[*].distribution_id)
}

output "web_wallet_prod_preview_host_zone" {
  description = "Zone prod-backed preview hosts sit under (wallet-pr-<n>.<zone>) — null when the tier hosts none."
  value       = local.web_wallet_prod_previews_enabled ? var.web_wallet_prod_preview_zone : null
}

output "web_wallet_prod_preview_auth_kvs_arn" {
  description = "KeyValueStore ARN holding the optional prod-backed wallet preview credential (operator-written)."
  value       = one(module.web_wallet_prod_previews[*].auth_kvs_arn)
}

output "web_wallet_proxy_function" {
  description = "svc-proxy Lambda name — the publish script's update-function-code target."
  value       = one(module.web_wallet[*].proxy_function_name)
}

output "web_wallet_domain" {
  description = "Web-wallet CloudFront domain (pre-DNS verification host)."
  value       = one(module.web_wallet[*].distribution_domain)
}

output "web_wallet_auth_kvs_arn" {
  description = "KeyValueStore ARN holding the basic-auth credential (operator-written, never in tfstate)."
  value       = one(module.web_wallet[*].auth_kvs_arn)
}

output "account_service_url" {
  description = "Stable account-service DNS, not the CloudFront domain."
  value       = "https://${local.account_service_host}"
}

output "zkmoney_api_url" {
  description = "Stable zkmoney-api DNS, not the CloudFront domain. Null unless the tier runs it."
  value       = var.enable_zkmoney_api ? "https://${local.zkmoney_api_host}" : null
}

output "ohttp_gateway_url" {
  description = "Stable ohttp-gateway DNS, the origin a build pins. Null unless the tier runs it."
  value       = var.enable_ohttp_gateway ? "https://${local.ohttp_gateway_host}" : null
}

output "cloud_console_reader" {
  description = "Reader role, parameter, key and console registry fields. Null unless cloud_console_reader is set."
  value = one([for reader in module.cloud_console_reader : {
    role_arn       = reader.role_arn
    parameter_arn  = reader.parameter_arn
    kms_key_arn    = reader.kms_key_arn
    kms_key_alias  = reader.kms_key_alias
    registry_entry = reader.registry_entry
  }])
}
