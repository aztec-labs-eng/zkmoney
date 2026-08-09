output "zone_id" {
  description = "Hosted zone ID for zk.money. Other roots (envs/*) reference this when creating records or delegated subzones."
  value       = aws_route53_zone.zk_money.zone_id
}

output "name_servers" {
  description = "Route 53 NS set. Step 1 of the GoDaddy cutover: set these as the domain's nameservers (replace all four GoDaddy ones)."
  value       = aws_route53_zone.zk_money.name_servers
}

output "ds_record" {
  description = "DS record for the parent (.money) registry, for verification against what the registry serves post-publication — actual publication happens via the (commented) aws_route53domains_delegation_signer_record after the registrar transfer. Format: <key tag> <algorithm> <digest type> <digest>."
  value       = aws_route53_key_signing_key.zk_money.ds_record
}

output "dnssec_kms_key_arn" {
  description = "us-east-1 KMS key backing the KSK. Never delete while the DS record is published."
  value       = aws_kms_key.dnssec.arn
}

output "oidc_role_arn" {
  description = "Core-infra apply role ARN. Set as the AWS_DEPLOY_ROLE_CORE environment secret on infra-core (used by upgrade-core.yml)."
  value       = module.oidc.role_arn
}

output "oidc_plan_role_arn" {
  description = "Core-infra plan role ARN (read-only). Set as the AWS_DEPLOY_ROLE_CORE_PLAN repository secret (used by upgrade-core.yml)."
  value       = module.oidc_plan.role_arn
}
