output "bucket_id" {
  value = aws_s3_bucket.this.id
}

output "bucket_arn" {
  value = aws_s3_bucket.this.arn
}

output "distribution_id" {
  value = aws_cloudfront_distribution.this.id
}

output "distribution_domain" {
  description = "Public domain of the CloudFront distribution. The tier's ADDRESS_REGISTRY_URL (`https://<this>/addresses/latest.json`) points here."
  value       = aws_cloudfront_distribution.this.domain_name
}

output "distribution_arn" {
  description = "CloudFront distribution ARN (log-delivery source)."
  value       = aws_cloudfront_distribution.this.arn
}
