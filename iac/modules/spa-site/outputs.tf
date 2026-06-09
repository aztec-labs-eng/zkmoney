output "distribution_domain_name" {
  value       = aws_cloudfront_distribution.this.domain_name
  description = "CloudFront domain; target for the wildcard Route53 ALIAS."
}

output "distribution_hosted_zone_id" {
  value       = aws_cloudfront_distribution.this.hosted_zone_id
  description = "CloudFront hosted zone id for the Route53 ALIAS alias{} block."
}

output "distribution_arn" {
  value = aws_cloudfront_distribution.this.arn
}

output "bucket" {
  value       = aws_s3_bucket.this.id
  description = "S3 bucket the SPA build is synced to."
}
