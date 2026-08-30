# Both outputs depend on the policy: log delivery (ALB access_logs, CloudWatch vended deliveries,
# WAF logging) is refused until the delivery principal's policy is attached.

output "bucket_name" {
  value      = aws_s3_bucket.this.bucket
  depends_on = [aws_s3_bucket_policy.this]
}

output "bucket_arn" {
  value      = aws_s3_bucket.this.arn
  depends_on = [aws_s3_bucket_policy.this]
}
