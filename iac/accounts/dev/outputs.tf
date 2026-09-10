output "zone_id" {
  value = aws_route53_zone.service.zone_id
}

output "name_servers" {
  description = "Must match the `dev` NS record set in the parent zk.money zone (iac/accounts/prod/dns.tf)."
  value       = aws_route53_zone.service.name_servers
}

output "admin_role_arn" {
  description = "Paste into the `dev` environment secret AWS_DEPLOY_ROLE_DEV."
  value       = module.admin.role_arn
}
