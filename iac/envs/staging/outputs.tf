output "ens_anchor_zone_ds_record" {
  description = "DS record for the staging zone's KSK. Once known, set staging_subzone_ds_record in iac/envs/shared/dns tfvars and apply that root to publish the DS in the zk.money parent zone — required before the ENS DNSRegistrar can verify proofs for _ens.staging.zk.money. Do NOT publish until iac/envs/shared/dns is serving the live NS delegation for this subzone (cutover step 3)."
  value       = aws_route53_key_signing_key.service.ds_record
}
