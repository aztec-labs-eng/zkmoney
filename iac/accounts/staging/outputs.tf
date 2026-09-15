output "ens_anchor_zone_ds_record" {
  description = "DS record for the staging zone's KSK. Once known, set staging_subzone_ds_record in iac/accounts/prod tfvars and apply that root to publish the DS in the zk.money parent zone — required before the ENS DNSRegistrar can verify proofs for _ens.staging.zk.money. Do NOT publish until iac/accounts/prod is serving the live NS delegation for this subzone (cutover step 3)."
  value       = aws_route53_key_signing_key.service.ds_record
}

output "admin_role_arn" {
  description = "Paste into the `staging` environment secret AWS_DEPLOY_ROLE_STAGING."
  value       = module.admin.role_arn
}

output "plan_role_arn" {
  description = "Paste into the repository secret AWS_DEPLOY_ROLE_STAGING_INFRA_PLAN (repo-level, not environment-scoped — the plan job carries no environment)."
  value       = module.plan.role_arn
}

output "preview_zone_name_servers" {
  description = "NS set of the preview zone; must match the `preview` delegation pinned in iac/accounts/prod/dns.tf. Apply that root before iac/zkmoney-app as staging, whose preview certificate validates inside this zone."
  value       = aws_route53_zone.preview.name_servers
}

output "name_ops_role_arn" {
  description = "Set as AWS_NAME_OPS_ROLE_ARN in the name-ops-staging GitHub environment."
  value       = module.name_ops.role_arn
}
