output "bucket_id" {
  value = aws_s3_bucket.this.id
}

output "bucket_arn" {
  value = aws_s3_bucket.this.arn
}

output "distribution_id" {
  description = "CloudFront distribution ID — the publish CLI invalidates profile paths here."
  value       = aws_cloudfront_distribution.this.id
}

output "distribution_domain" {
  description = "Public domain of the CloudFront distribution. A build's baked profile URL is https://<this>/profiles/<profileId>.json."
  value       = aws_cloudfront_distribution.this.domain_name
}

output "profiles_base_url" {
  description = "Base URL profile documents resolve under (raw CloudFront domain; no DNS-propagation wait)."
  value       = "https://${aws_cloudfront_distribution.this.domain_name}/profiles/"
}

output "distribution_arn" {
  description = "CloudFront distribution ARN (log-delivery source)."
  value       = aws_cloudfront_distribution.this.arn
}
