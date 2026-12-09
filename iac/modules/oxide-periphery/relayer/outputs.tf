output "aws_region" { value = var.aws_region }
output "environment" { value = var.environment }
output "target" { value = var.target }
output "relayer_id" { value = var.relayer_id }
output "vpc_id" { value = local.network.vpc_id }
output "public_subnet_ids" { value = local.network.public_subnet_ids }
output "service_subnet_ids" { value = local.network.service_subnet_ids }
output "relayer_security_group_id" { value = aws_security_group.relayer.id }
output "repository_url" { value = var.repository.url }
output "repository_arn" { value = var.repository.arn }
output "log_group_name" { value = aws_cloudwatch_log_group.relayer.name }
output "log_group_arn" { value = aws_cloudwatch_log_group.relayer.arn }
output "otel_metrics_endpoint_url" { value = var.otel_collector == null ? null : var.otel_collector.metrics_endpoint_url }
output "secret_arns" { value = local.secret_arns }
output "secrets_kms_key_arn" { value = aws_kms_key.secrets.arn }
output "shared_secrets_kms_key_arn" { value = var.shared_secrets_kms_key_arn }
output "instance_id" { value = aws_instance.relayer.id }
output "portal" { value = lower(var.portal) }
output "major_version" { value = var.major_version }
output "rollup_version" { value = var.rollup_version }
output "manifest_url" { value = var.manifest_url }
output "policy" { value = var.policy }
output "state_volume_id" { value = aws_ebs_volume.state.id }
output "release_parameter_name" { value = aws_ssm_parameter.release.name }
output "image_uri" { value = local.image_uri }
output "alarm_names" {
  value = [aws_cloudwatch_metric_alarm.instance.alarm_name, aws_cloudwatch_metric_alarm.healthy.alarm_name, aws_cloudwatch_metric_alarm.cursor_age.alarm_name, aws_cloudwatch_metric_alarm.disk_free.alarm_name]
}
