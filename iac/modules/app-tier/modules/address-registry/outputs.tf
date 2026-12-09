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
  description = "Public domain of the CloudFront distribution serving the frozen addresses/*.json."
  value       = aws_cloudfront_distribution.this.domain_name
}

output "cors_policy_id" {
  description = "The response headers policy of the registry: CORS for any origin, GET/HEAD/OPTIONS."
  value       = aws_cloudfront_response_headers_policy.cors.id
}
