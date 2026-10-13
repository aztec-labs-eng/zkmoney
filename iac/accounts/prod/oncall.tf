# Pages on-call from the same topics Slack reads. Grafana OnCall confirms the subscription itself.

resource "aws_sns_topic_subscription" "oncall_regional" {
  count = local.regional_alerts_distinct ? 1 : 0

  topic_arn              = one(module.regional_alerts[*].arn)
  protocol               = "https"
  endpoint               = var.oncall_sns_endpoint
  endpoint_auto_confirms = true
}

resource "aws_sns_topic_subscription" "oncall_us_east_1" {
  provider = aws.us_east_1

  topic_arn              = module.us_east_1_alerts.arn
  protocol               = "https"
  endpoint               = var.oncall_sns_endpoint
  endpoint_auto_confirms = true
}
