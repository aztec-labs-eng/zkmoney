output "alert_topic_arn" {
  description = "Destination-neutral SNS topic for alarm notifications."
  value       = aws_sns_topic.alerts.arn
}

output "alert_topic_name" {
  value = aws_sns_topic.alerts.name
}

output "dashboard_name" {
  value = one(aws_cloudwatch_dashboard.this[*].dashboard_name)
}

output "alarm_arns" {
  value = { for key, alarm in aws_cloudwatch_metric_alarm.this : key => alarm.arn }
}
