output "task_definition_arn" {
  description = "Latest task definition revision ARN. The scheduler resolves the family (without the revision suffix) on each fire."
  value       = aws_ecs_task_definition.this.arn
}

output "task_definition_family" {
  description = "Family name (e.g. obsidion-staging-email-registry-jwk-cron). Use this in the deploy workflow when registering new revisions."
  value       = aws_ecs_task_definition.this.family
}

output "task_role_name" {
  description = "Task role name. Attach extra policies (e.g. external SQS/KMS access) to this role from the env layer."
  value       = aws_iam_role.task.name
}

output "task_role_arn" {
  value = aws_iam_role.task.arn
}

output "schedule_name" {
  value = aws_scheduler_schedule.this.name
}

output "schedule_arn" {
  value = aws_scheduler_schedule.this.arn
}

output "log_group_name" {
  description = "CloudWatch log group for the cron task. Tail this to debug schedule fires."
  value       = aws_cloudwatch_log_group.this.name
}
