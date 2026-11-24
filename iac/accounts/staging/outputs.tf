output "ens_anchor_zone_ds_record" {
  description = "DS record for the staging zone's KSK. Once known, set staging_subzone_ds_record in iac/accounts/prod tfvars and apply that root to publish the DS in the zk.money parent zone — required before the ENS DNSRegistrar can verify proofs for _ens.staging.zk.money. Do NOT publish until iac/accounts/prod is serving the live NS delegation for this subzone (cutover step 3)."
  value       = aws_route53_key_signing_key.service.ds_record
}

output "deploy_role_arn" {
  description = "Paste into the `staging` environment secret AWS_DEPLOY_ROLE_STAGING."
  value       = module.deploy.role_arn
}

output "plan_role_arn" {
  description = "Paste into the repository secret AWS_DEPLOY_ROLE_STAGING_INFRA_PLAN (repo-level, not environment-scoped — the plan job carries no environment)."
  value       = module.plan.role_arn
}

output "preview_zone_name_servers" {
  description = "NS set of the preview zone; must match the `preview` delegation pinned in iac/accounts/prod/dns.tf. Apply that root before iac/zkmoney-app as staging, whose preview certificate validates inside this zone."
  value       = aws_route53_zone.preview.name_servers
}

output "feature_config_publish_role_arn" {
  description = "Set as the AWS_ROLE_ARN secret in the cdn-staging GitHub environment."
  value       = module.feature_config_publish.role_arn
}

output "preview_role_arn" {
  description = "Set as the AWS_PREVIEW_ROLE_ARN variable in the preview-deployments GitHub environment."
  value       = module.preview.role_arn
}

output "marketing_role_arn" {
  description = "Set as the AWS_MARKETING_ROLE_ARN variable in the marketing-staging GitHub environment."
  value       = module.marketing.role_arn
}

output "maintenance_role_arn" {
  description = "Set as the AWS_MAINTENANCE_ROLE_ARN variable in the maintenance-staging GitHub environment."
  value       = module.maintenance.role_arn
}

output "oxide_periphery_deploy_role_arns" {
  description = "Set each as the AWS_DEPLOYMENT_ROLE_ARN variable in its GitHub environment (oxide-periphery-v6-staging)."
  value       = { for environment, role in module.oxide_periphery_deploy : environment => role.role_arn }
}
