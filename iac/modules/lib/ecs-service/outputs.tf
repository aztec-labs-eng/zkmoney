output "service_name" {
  value = aws_ecs_service.this.name
}

output "service_arn" {
  value = aws_ecs_service.this.id
}

output "task_role_arn" {
  description = "Application-runtime IAM role. Add additional policies (e.g. RDS auth, KMS) by attaching to this role from the env root."
  value       = aws_iam_role.task.arn
}

output "task_role_name" {
  value = aws_iam_role.task.name
}

output "target_group_arn" {
  value = aws_lb_target_group.this.arn
}

output "target_group_arn_suffix" {
  value = aws_lb_target_group.this.arn_suffix
}

output "log_group_name" {
  value = aws_cloudwatch_log_group.this.name
}

output "discovery_service_arn" {
  description = "Cloud Map discovery service ARN; null unless cloudmap_namespace_id is set."
  value       = one(aws_service_discovery_service.this[*].arn)
}

output "discovery_service_name" {
  description = "DNS name without port (null unless cloudmap_namespace_id is set). Internal callers reach this service at http://<this>.<namespace>:<container_port>."
  value       = one(aws_service_discovery_service.this[*].name)
}

output "image" {
  description = "The image the task definition runs: the deployed one when track_deployed_image is set."
  value       = local.effective_image
}
