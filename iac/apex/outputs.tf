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
