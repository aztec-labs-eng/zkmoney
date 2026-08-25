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

output "noir_cache_bucket" {
  description = "Set as the repository variable NOIR_CACHE_BUCKET."
  value       = aws_s3_bucket.noir_cache.id
}

output "noir_cache_write_role_arn" {
  description = "Repository secret AWS_NOIR_CACHE_WRITE_ROLE. Assumed only by pushes to next; the only writer of trusted/."
  value       = module.noir_cache_write.role_arn
}

output "noir_cache_pr_role_arn" {
  description = "Repository secret AWS_NOIR_CACHE_PR_ROLE. Assumed by pull requests: reads trusted/, writes pr/."
  value       = module.noir_cache_pr.role_arn
}

output "noir_cache_read_role_arn" {
  description = "Repository secret AWS_NOIR_CACHE_READ_ROLE. Assumed by deploys and releases: trusted/ only, and explicitly denied pr/."
  value       = module.noir_cache_read.role_arn
}
