output "distribution_id" {
  value = aws_cloudfront_distribution.this.id
}

output "distribution_domain" {
  description = "Public domain (e.g. d1234.cloudfront.net). Point the alias DNS record at this."
  value       = aws_cloudfront_distribution.this.domain_name
}

output "distribution_arn" {
  value = aws_cloudfront_distribution.this.arn
}

output "hosted_zone_id" {
  description = "For Route53 alias records — always Z2FDTNDATAQYW2 for CloudFront, exposed here as a convenience."
  value       = aws_cloudfront_distribution.this.hosted_zone_id
}
