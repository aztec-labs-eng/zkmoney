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
  description = "KeyValueStore ARN for the basic-auth, preview-basic-auth and campaign-origin-secret keys (aws cloudfront-keyvaluestore update-keys --kvs-arn <arn> ...)."
  value       = aws_cloudfront_key_value_store.auth.arn
}

output "svc_proxy_origin_domain" {
  description = "Hostname of the svc-proxy Lambda URL — the /svc/* origin for a distribution that shares this tier's proxy (preview-host)."
  value       = local.proxy_domain
}

output "svc_proxy_origin_verify" {
  description = "x-origin-verify value the svc-proxy requires on origin requests."
  value       = random_password.origin_verify.result
  sensitive   = true
}
