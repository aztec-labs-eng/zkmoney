output "bucket_id" {
  description = "S3 bucket the publish script syncs the built bundle into."
  value       = aws_s3_bucket.this.id
}

output "distribution_id" {
  description = "CloudFront distribution id (invalidations)."
  value       = aws_cloudfront_distribution.this.id
}

output "distribution_domain" {
  description = "CloudFront domain (Route53 alias target; pre-DNS verification host)."
  value       = aws_cloudfront_distribution.this.domain_name
}

output "preview_distribution_id" {
  description = "Shared PR-preview CloudFront distribution id (invalidations); null when previews are disabled."
  value       = one(aws_cloudfront_distribution.previews[*].id)
}

output "preview_distribution_domain" {
  description = "Shared PR-preview CloudFront domain (wildcard Route53 alias target); null when previews are disabled."
  value       = one(aws_cloudfront_distribution.previews[*].domain_name)
}

output "proxy_function_name" {
  description = "svc-proxy Lambda name — the publish script's update-function-code target."
  value       = module.svc_proxy.function_name
}

output "auth_kvs_arn" {
  description = "KeyValueStore ARN for the basic-auth credential (aws cloudfront-keyvaluestore update-keys --kvs-arn <arn> ...)."
  value       = aws_cloudfront_key_value_store.auth.arn
}

output "distribution_arn" {
  description = "CloudFront distribution ARN (log-delivery source)."
  value       = aws_cloudfront_distribution.this.arn
}

output "preview_distribution_arn" {
  description = "Shared PR-preview distribution ARN (log-delivery source); null when previews are disabled."
  value       = one(aws_cloudfront_distribution.previews[*].arn)
}
