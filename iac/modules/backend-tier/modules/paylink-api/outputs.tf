output "table_name" {
  value = module.table.name
}

output "api_endpoint" {
  description = "Direct API Gateway endpoint (CloudFront-fronted in production traffic)."
  value       = aws_apigatewayv2_api.this.api_endpoint
}

output "distribution_domain" {
  description = "Public CDN domain. Point the paylink Route53 ALIAS here."
  value       = module.cloudfront.distribution_domain
}

output "distribution_id" {
  description = "For cache invalidations."
  value       = module.cloudfront.distribution_id
}

output "hosted_zone_id" {
  description = "CloudFront hosted-zone ID for the Route53 ALIAS record."
  value       = module.cloudfront.hosted_zone_id
}
