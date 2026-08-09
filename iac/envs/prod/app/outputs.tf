# Re-exports from module.backend_tier — names kept stable for the runbook's
# `terraform output` steps. (oidc_role_arn lives in admin-role.tf.)

# account-service domainOwner (BYOK). In PendingImport until kms-import-material.sh
# runs; kms:Sign fails before then. Derive its address (kms-eoa-address.mjs) and
# Registry-authorize it; set OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN.
output "domain_owner_key_arn" {
  description = "KMS ARN of the account-service domainOwner (BYOK)."
  value       = module.backend_tier.domain_owner_key_arn
}

output "domain_owner_alias" {
  value = module.backend_tier.domain_owner_alias
}

# Inputs rds-bootstrap.sh reads (exported in the bastion SSM session).
output "bastion_instance_id" {
  description = "SSM start-session target for running rds-bootstrap.sh."
  value       = module.backend_tier.bastion_instance_id
}

output "rds_master_secret_arn" {
  value = module.backend_tier.rds_master_secret_arn
}

output "rds_endpoint" {
  value = module.backend_tier.rds_endpoint
}

output "rds_port" {
  value = module.backend_tier.rds_port
}

output "address_registry_bucket" {
  description = "Prod address-registry S3 bucket — the contract-deploy workflow uploads addresses/*.json here."
  value       = module.backend_tier.address_registry_bucket
}

output "address_registry_url" {
  description = "ADDRESS_REGISTRY_URL for prod services (raw CloudFront domain; also reachable at https://addresses.<zone>/)."
  value       = module.backend_tier.address_registry_url
}

output "address_registry_distribution_id" {
  description = "CloudFront distribution ID — for cache invalidations after publishing addresses."
  value       = module.backend_tier.address_registry_distribution_id
}
