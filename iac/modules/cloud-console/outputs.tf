output "url" { value = "https://${var.host}" }
output "ecr_url" { value = aws_ecr_repository.this.repository_url }
output "cluster_name" { value = aws_ecs_cluster.this.name }
output "service_name" { value = module.service.service_name }
output "task_role_arn" { value = module.service.task_role_arn }
output "task_security_group_id" { value = aws_security_group.task.id }
output "transaction_table" { value = aws_dynamodb_table.transactions.name }
output "log_group" { value = module.service.log_group_name }
