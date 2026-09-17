output "web_acl_arn" {
  description = "Pass to a CloudFront distribution's web_acl_id (CLOUDFRONT scope) or rely on this module's own ALB association (REGIONAL scope)."
  value       = aws_wafv2_web_acl.this.arn
}

output "web_acl_id" {
  value = aws_wafv2_web_acl.this.id
}

output "web_acl_name" {
  value = aws_wafv2_web_acl.this.name
}

output "log_group_name" {
  value = one(aws_cloudwatch_log_group.waf[*].name)
}
