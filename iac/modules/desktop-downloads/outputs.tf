output "bucket_id" {
  value = aws_s3_bucket.this.id
}

output "bucket_arn" {
  value = aws_s3_bucket.this.arn
}

output "distribution_id" {
  description = "The publish workflow invalidates /desktop/latest* against this."
  value       = aws_cloudfront_distribution.this.id
}

output "distribution_arn" {
  value = aws_cloudfront_distribution.this.arn
}

output "distribution_domain" {
  description = "Public domain of the CloudFront distribution. The dl.<zone> Route53 ALIAS points here."
  value       = aws_cloudfront_distribution.this.domain_name
}

# No trailing slash: consumers append /<version>/… or /latest.json.
output "downloads_base_url" {
  description = "Base URL the download page and electron-updater build asset URLs from."
  value       = "https://${length(var.aliases) > 0 ? var.aliases[0] : aws_cloudfront_distribution.this.domain_name}/desktop"
}
