output "role_arn" {
  description = "Role ARN. Wire into the repo's AWS_DEPLOY_ROLE_* secret."
  value       = aws_iam_role.this.arn
}

output "role_name" {
  value = aws_iam_role.this.name
}
