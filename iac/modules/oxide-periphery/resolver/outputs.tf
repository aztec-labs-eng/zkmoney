output "vpc_id" { value = local.network.vpc_id }
output "environment" { value = var.environment }
output "target" { value = var.target }
output "operator_id" { value = var.operator_id }
output "aws_region" { value = var.aws_region }
output "public_subnet_ids" { value = local.network.public_subnet_ids }
output "service_subnet_ids" { value = local.network.service_subnet_ids }
output "data_subnet_ids" { value = local.network.data_subnet_ids }
output "gateway_security_group_id" { value = aws_security_group.gateway.id }
output "otel_metrics_endpoint_url" { value = var.otel_collector.metrics_endpoint_url }
output "proxy_security_group_id" { value = aws_security_group.proxy.id }
output "repository_url" { value = var.repository.url }
output "repository_arn" { value = var.repository.arn }
output "db_identifier" { value = aws_db_instance.resolver.identifier }
output "db_name" { value = var.db_name }
output "db_endpoint" { value = aws_db_instance.resolver.endpoint }
output "db_master_secret_arn" { value = aws_db_instance.resolver.master_user_secret[0].secret_arn }
output "valkey_endpoint" { value = aws_elasticache_replication_group.resolver.primary_endpoint_address }
locals {
  secret_arns = merge(
    { for name, secret in aws_secretsmanager_secret.resolver : name => secret.arn },
    { for slot, ref in local.shared_secret_slots : slot => var.shared_secret_arns[ref] },
    {
      "l2-account-secret" = aws_secretsmanager_secret.resolver["l2-account"].arn
      "l2-account-salt"   = aws_secretsmanager_secret.resolver["l2-account"].arn
    }
  )
}
output "secret_arns" { value = local.secret_arns }
output "secrets_kms_key_arn" { value = aws_kms_key.secrets.arn }
output "shared_secrets_kms_key_arn" { value = var.shared_secrets_kms_key_arn }
output "log_groups" {
  value = { gateway = aws_cloudwatch_log_group.gateway.name, indexer = aws_cloudwatch_log_group.indexer.name, authorizer = aws_cloudwatch_log_group.authorizer.name, bootstrap = aws_cloudwatch_log_group.bootstrap.name, api = aws_cloudwatch_log_group.api.name }
}
output "log_group_arns" {
  value = {
    gateway    = aws_cloudwatch_log_group.gateway.arn
    indexer    = aws_cloudwatch_log_group.indexer.arn
    authorizer = aws_cloudwatch_log_group.authorizer.arn
    bootstrap  = aws_cloudwatch_log_group.bootstrap.arn
    api        = aws_cloudwatch_log_group.api.arn
  }
}
output "bootstrap_instance_id" { value = try(aws_instance.bootstrap[0].id, null) }

output "db_proxy_endpoint" { value = aws_db_proxy.resolver.endpoint }
output "db_proxy_name" { value = aws_db_proxy.resolver.name }
output "api_id" { value = aws_apigatewayv2_api.resolver.id }
output "api_execution_arn" { value = aws_apigatewayv2_api.resolver.execution_arn }
output "stage_name" { value = aws_apigatewayv2_stage.live.name }
output "authorizer_id" { value = aws_apigatewayv2_authorizer.origin.id }
output "cloudfront_distribution_id" { value = aws_cloudfront_distribution.resolver.id }
output "public_domain" { value = var.public_domain }
output "origin_domain" { value = var.origin_domain }
output "public_url" { value = "https://${var.public_domain}" }
output "gateway_role_arn" { value = aws_iam_role.gateway.arn }
output "foundation_alarm_names" {
  value = [
    aws_cloudwatch_metric_alarm.api_5xx.alarm_name,
    aws_cloudwatch_metric_alarm.api_429.alarm_name,
    aws_cloudwatch_metric_alarm.valkey_evictions.alarm_name,
    aws_cloudwatch_metric_alarm.valkey_cpu.alarm_name,
    aws_cloudwatch_metric_alarm.db_storage.alarm_name,
    aws_cloudwatch_metric_alarm.db_connections.alarm_name
  ]
}

output "gateway_function_name" { value = one(aws_lambda_function.gateway[*].function_name) }
output "gateway_alias_arn" { value = one(aws_lambda_alias.gateway[*].arn) }
output "indexer_function_name" { value = one(aws_lambda_function.indexer[*].function_name) }
output "alarm_names" {
  value = concat([
    aws_cloudwatch_metric_alarm.api_5xx.alarm_name,
    aws_cloudwatch_metric_alarm.api_429.alarm_name,
    aws_cloudwatch_metric_alarm.valkey_evictions.alarm_name,
    aws_cloudwatch_metric_alarm.valkey_cpu.alarm_name,
    aws_cloudwatch_metric_alarm.db_storage.alarm_name,
    aws_cloudwatch_metric_alarm.db_connections.alarm_name
  ], aws_cloudwatch_metric_alarm.gateway_errors[*].alarm_name, aws_cloudwatch_metric_alarm.gateway_duration[*].alarm_name, aws_cloudwatch_metric_alarm.gateway_throttles[*].alarm_name, aws_cloudwatch_metric_alarm.indexer_errors[*].alarm_name)
}
