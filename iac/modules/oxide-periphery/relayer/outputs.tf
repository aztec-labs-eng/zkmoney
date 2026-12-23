output "environment" { value = var.environment }
output "target" { value = var.target }
output "relayer_id" { value = var.relayer_id }
output "instance_id" { value = aws_instance.relayer.id }
output "prover_instance_id" {
  description = "Null without a prover node."
  value       = one(aws_instance.prover[*].id)
}
output "state_volume_id" { value = aws_ebs_volume.state.id }
output "log_group_name" { value = aws_cloudwatch_log_group.relayer.name }
output "prover_log_group_name" { value = one(aws_cloudwatch_log_group.prover[*].name) }
output "release_parameter_name" { value = aws_ssm_parameter.release.name }
output "relayer_address_parameter_name" { value = local.relayer_address_parameter }
output "image_uri" { value = local.image_uri }
output "secret_arns" { value = local.secret_arns }
output "alarm_names" {
  value = concat(
    [for alarm in aws_cloudwatch_metric_alarm.instance : alarm.alarm_name],
    [for alarm in aws_cloudwatch_metric_alarm.healthy : alarm.alarm_name],
    [for alarm in aws_cloudwatch_metric_alarm.disk_free : alarm.alarm_name],
    [aws_cloudwatch_metric_alarm.poll_failing.alarm_name],
  )
}
