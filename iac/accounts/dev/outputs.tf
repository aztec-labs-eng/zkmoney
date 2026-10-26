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

output "ci_cache_repository_variables" {
  description = "Repository variables for CI cache observation; set CI_CACHE_CONTEXT separately before warming."
  value = {
    CI_CACHE_URL        = "s3://${aws_s3_bucket.ci_cache.bucket}/${local.ci_cache_prefix}"
    CI_CACHE_REGION     = var.aws_region
    CI_CACHE_READ_ROLE  = module.ci_cache_reader.role_arn
    CI_CACHE_WRITE_ROLE = module.ci_cache_writer.role_arn
    CI_CACHE_MODE       = "observe"
  }
}
