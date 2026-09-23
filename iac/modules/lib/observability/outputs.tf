output "alert_topic_arn" {
  description = "SNS topic receiving alarm notifications, either supplied by the caller or owned by this module."
  value       = local.notification_topic_arn
}

output "alert_topic_name" {
  value = split(":", local.notification_topic_arn)[5]
}

output "dashboard_name" {
  value = one(aws_cloudwatch_dashboard.this[*].dashboard_name)
}

output "alarm_arns" {
  value = { for key, alarm in aws_cloudwatch_metric_alarm.this : key => alarm.arn }
}
