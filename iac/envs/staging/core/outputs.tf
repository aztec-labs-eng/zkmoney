output "ens_anchor_zone_ds_record" {
  description = "DS record for the staging zone's KSK. Once known, set staging_subzone_ds_record in iac/envs/prod/core tfvars and apply that root to publish the DS in the zk.money parent zone — required before the ENS DNSRegistrar can verify proofs for _ens.staging.zk.money. Do NOT publish until iac/envs/prod/core is serving the live NS delegation for this subzone (cutover step 3)."
  value       = aws_route53_key_signing_key.service.ds_record
}

output "oidc_role_arn" {
  description = "Paste into GitHub Actions secret AWS_DEPLOY_ROLE_STAGING."
  value       = module.oidc.role_arn
}

output "oidc_infra_role_arn" {
  description = "Paste into GitHub Actions secret AWS_DEPLOY_ROLE_STAGING_INFRA (environment-scoped to `staging`)."
  value       = module.oidc_infra.role_arn
}

output "oidc_infra_plan_role_arn" {
  description = "Paste into GitHub Actions secret AWS_DEPLOY_ROLE_STAGING_INFRA_PLAN (repo-level, not environment-scoped)."
  value       = module.oidc_infra_plan.role_arn
}
