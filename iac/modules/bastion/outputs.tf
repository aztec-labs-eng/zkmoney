output "instance_id" {
  description = "Use with `aws ssm start-session --target <id>` or SendCommand to run the rds-bootstrap.sh script."
  value       = aws_instance.this.id
}

output "security_group_id" {
  value = aws_security_group.this.id
}

output "iam_role_arn" {
  value = aws_iam_role.this.arn
}
