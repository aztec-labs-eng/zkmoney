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

output "cloud_console" {
  description = "Handoff for the cloud-console repository: role ARNs and trusted subjects, the audience, the backend settings for infra/console, and the permissions boundary its roles must carry. Null while var.cloud_console is null."
  value = local.cloud_console_enabled ? {
    account_id = local.cloud_console_account
    region     = local.cloud_console_region
    audience   = "sts.amazonaws.com"
    roles = {
      for name, role in module.cloud_console_role : name => { arn = role.role_arn, subjects = role.subjects }
    }
    backend = {
      bucket       = aws_s3_bucket.cloud_console_state[0].bucket
      key          = local.cloud_console_state_key
      region       = local.cloud_console_region
      kms_key_id   = aws_kms_key.cloud_console_state[0].arn
      use_lockfile = true
      encrypt      = true
    }
    permissions_boundary_arn = aws_iam_policy.cloud_console_workload_boundary[0].arn
  } : null
}
