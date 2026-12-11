output "apex_distribution_id" {
  value = module.apex_tier.distribution_id
}

output "apex_distribution_domain_name" {
  description = "The _<host> TXT value an alias move checks."
  value       = module.apex_tier.distribution_domain_name
}

output "site_bucket" {
  value = module.apex_tier.site_bucket
}

output "auth_web" {
  description = "Auth hosting and publication destinations; null on dev and staging."
  value = local.production ? {
    bucket              = module.auth_web[0].bucket_id
    bucket_arn          = module.auth_web[0].bucket_arn
    distribution_id     = module.auth_web[0].distribution_id
    distribution_arn    = module.auth_web[0].distribution_arn
    distribution_domain = module.auth_web[0].distribution_domain
    hosted_zone_id      = module.auth_web[0].hosted_zone_id
  } : null
}

output "desktop_download_web" {
  description = "Download and docs hosting and publication destinations; null on dev."
  value = local.desktop_download_web ? {
    bucket              = module.desktop_download_web[0].bucket_id
    distribution_id     = module.desktop_download_web[0].distribution_id
    distribution_domain = module.desktop_download_web[0].distribution_domain
  } : null
}
