output "bucket_id" {
  description = "S3 bucket the publish script syncs preview bundles into (previews/<handle>/)."
  value       = aws_s3_bucket.this.id
}

output "distribution_id" {
  description = "CloudFront distribution id."
  value       = aws_cloudfront_distribution.this.id
}

output "distribution_domain" {
  description = "CloudFront domain (the wildcard Route 53 alias target)."
  value       = aws_cloudfront_distribution.this.domain_name
}

output "auth_kvs_arn" {
  description = "KeyValueStore ARN for the optional preview-basic-auth credential and required campaign origin-secret (aws cloudfront-keyvaluestore put-key --kvs-arn <arn> ...)."
  value       = aws_cloudfront_key_value_store.auth.arn
}
