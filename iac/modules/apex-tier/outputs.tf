output "distribution_id" {
  value = aws_cloudfront_distribution.apex.id
}

output "distribution_arn" {
  value = aws_cloudfront_distribution.apex.arn
}

output "distribution_domain_name" {
  description = "The distribution's CloudFront domain: the _<host> TXT value an alias move checks."
  value       = aws_cloudfront_distribution.apex.domain_name
}

output "site_bucket" {
  value = aws_s3_bucket.site.id
}
