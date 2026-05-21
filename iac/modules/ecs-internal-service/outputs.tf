output "service_name" {
  value = aws_ecs_service.this.name
}

output "service_arn" {
  value = aws_ecs_service.this.id
}

output "task_role_arn" {
  description = "Per-service IAM role. Attach extra policies (e.g. kms:Sign on the L1 EOA key for bridge-relayer) externally."
  value       = aws_iam_role.task.arn
}

output "task_role_name" {
  value = aws_iam_role.task.name
}

output "log_group_name" {
  value = aws_cloudwatch_log_group.this.name
}

output "discovery_service_arn" {
  value = aws_service_discovery_service.this.arn
}

output "discovery_service_name" {
  description = "DNS name without port. Internal callers reach this service at http://<this>.<namespace>:<container_port>."
  value       = aws_service_discovery_service.this.name
}
