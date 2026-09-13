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
  description = "NS set of the preview zone. Set as preview_subzone_name_servers in iac/accounts/prod and apply that root to delegate the zone here — before iac/deployment is applied as staging, whose preview certificate validates inside it."
  value       = aws_route53_zone.preview.name_servers
}
