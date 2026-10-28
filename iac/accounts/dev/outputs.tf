output "zone_id" {
  value = aws_route53_zone.service.zone_id
}

output "name_servers" {
  description = "Must match the `dev` NS record set in the parent zk.money zone (iac/accounts/prod/dns.tf)."
  value       = aws_route53_zone.service.name_servers
}

output "admin_role_arn" {
  description = "GitHub Actions deploy role for the dev tier."
  value       = module.admin.role_arn
}

output "plyg_name_servers" {
  value = aws_route53_zone.plyg.name_servers
}

output "plyg_deploy_role_arn" {
  value = module.plyg_deploy_role.role_arn
}
