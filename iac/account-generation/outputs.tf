output "candidate_task_definition" {
  value = aws_ecs_task_definition.candidate.arn
}
output "active_task_definition" {
  value = var.active_task_definition
}
output "service_name" {
  value = one(aws_ecs_service.api[*].name)
}
output "candidate_image" {
  value = var.image
}
output "profile_sha256" {
  value = var.profile_sha256
}
output "database_schema" {
  value = local.schema
}
output "url" {
  value = "https://${local.host}"
}
