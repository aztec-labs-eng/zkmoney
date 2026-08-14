output "name_servers" {
  description = "Delegate the zone: create an NS record set for the zone name in the parent zk.money zone (prod account) holding these four values."
  value       = aws_route53_zone.env.name_servers
}

output "zone_id" {
  description = "Pass as -var dns_zone_id to iac/launch-campaign so it creates the api_domain alias record."
  value       = aws_route53_zone.env.zone_id
}

output "launch_api_certificate_arn" {
  description = "Pass as -var api_certificate_arn to iac/launch-campaign (issued only once the zone is delegated)."
  value       = local.launch_api_domain != null ? aws_acm_certificate.launch_api[0].arn : null
}

output "launch_cdn_certificate_arn" {
  description = "us-east-1 certificate for the OG CDN; iac/launch-campaign looks it up by domain, or pass as -var cdn_certificate_arn."
  value       = local.launch_cdn_domain != null ? aws_acm_certificate.launch_cdn[0].arn : null
}
