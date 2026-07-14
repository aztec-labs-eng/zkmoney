# account-service domainOwner (BYOK). In PendingImport until kms-import-material.sh
# runs; kms:Sign fails before then. Derive its address (kms-eoa-address.mjs) and
# Registry-authorize it; set OXIDE_ACCOUNT_DOMAIN_OWNER_KMS_KEY_ARN.
output "domain_owner_key_arn" {
  description = "KMS ARN of the account-service domainOwner (BYOK)."
  value       = module.account_service_domain_owner.key_arn
}

output "domain_owner_alias" {
  value = module.account_service_domain_owner.alias
}

# account-service paymaster signer (AWS-generated). Usable immediately after apply.
# Derive its address and OxidePaymaster.setSigner(addr); set
# OXIDE_ACCOUNT_PAYMASTER_SIGNER_KMS_KEY_ARN.
output "paymaster_signer_key_arn" {
  description = "KMS ARN of the account-service paymaster signer (AWS-generated)."
  value       = module.account_service_paymaster_signer.key_arn
}

output "paymaster_signer_alias" {
  value = module.account_service_paymaster_signer.alias
}
