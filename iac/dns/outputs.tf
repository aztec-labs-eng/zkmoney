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

output "staging_ds_record" {
  description = "DS record published in zk.money for the staging.zk.money KSK — for verification after apply. Use `dig staging.zk.money DS +short` to confirm it matches what the zone serves."
  value       = aws_route53_key_signing_key.staging.ds_record
}
