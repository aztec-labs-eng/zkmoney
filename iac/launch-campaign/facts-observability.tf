locals {
  facts_metric_namespace = "LaunchCampaign/Facts/${var.environment}"
  facts_streams = toset([
    "signup", "access_granted", "reward", "eligibility", "invite_visited", "invite_converted", "push_delivered", "push_clicked",
  ])
  facts_signals = {
    Success  = { pattern = "{ $.job = \"lcw.facts-forward\" && $.status = \"success\" }", value = "1", unit = "Count" }
    Failure  = { pattern = "{ $.job = \"lcw.facts-forward\" && $.status = \"failure\" }", value = "1", unit = "Count" }
    Duration = { pattern = "{ $.job = \"lcw.facts-forward\" && $.durationMs = * }", value = "$.durationMs", unit = "Milliseconds" }
  }
  facts_failure_alarms = {
    task        = { namespace = local.facts_metric_namespace, metric = "Failure", dimensions = {} }
    execution   = { namespace = "AWS/Lambda", metric = "Errors", dimensions = { FunctionName = local.facts_function_name } }
    expired     = { namespace = "AWS/Lambda", metric = "AsyncEventsDropped", dimensions = { FunctionName = local.facts_function_name } }
    destination = { namespace = "AWS/Lambda", metric = "DestinationDeliveryFailures", dimensions = { FunctionName = local.facts_function_name } }
    delivery    = { namespace = "AWS/Scheduler", metric = "TargetErrorCount", dimensions = { ScheduleGroup = local.facts_group_name } }
    dropped     = { namespace = "AWS/Scheduler", metric = "InvocationDroppedCount", dimensions = { ScheduleGroup = local.facts_group_name } }
  }
}

resource "aws_cloudwatch_log_metric_filter" "facts" {
  for_each       = local.facts_enabled ? local.facts_signals : {}
  name           = "facts-${each.key}"
  log_group_name = aws_cloudwatch_log_group.facts[0].name
  pattern        = each.value.pattern
  metric_transformation {
    name          = each.key
    namespace     = local.facts_metric_namespace
    value         = each.value.value
    unit          = each.value.unit
    default_value = 0
  }
}

resource "aws_cloudwatch_log_metric_filter" "facts_stream" {
  for_each       = local.facts_enabled ? local.facts_streams : toset([])
  name           = "facts-sent-${each.key}"
  log_group_name = aws_cloudwatch_log_group.facts[0].name
  pattern        = "{ $.job = \"lcw.facts-forward\" && $.status = \"success\" }"
  metric_transformation {
    name          = "Sent-${each.key}"
    namespace     = local.facts_metric_namespace
    value         = "$.sent.${each.key}"
    unit          = "Count"
    default_value = 0
  }
}

resource "aws_cloudwatch_metric_alarm" "facts_failure" {
  for_each            = local.facts_enabled ? local.facts_failure_alarms : {}
  alarm_name          = "${local.facts_function_name}-${each.key}-failure"
  alarm_description   = "Campaign facts ${each.key} failure. Inspect the dedicated worker logs and delivery/execution failure queues."
  namespace           = each.value.namespace
  metric_name         = each.value.metric
  dimensions          = each.value.dimensions
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  actions_enabled     = length(var.facts_alarm_actions) > 0
  alarm_actions       = var.facts_alarm_actions
  ok_actions          = var.facts_alarm_actions
}

resource "aws_cloudwatch_metric_alarm" "facts_missing_success" {
  count               = local.facts_enabled && (var.facts_schedule_enabled || var.facts_absence_alarm_enabled) ? 1 : 0
  alarm_name          = "${local.facts_function_name}-missing-success"
  alarm_description   = "No completed live facts run for two hourly periods. Dry runs do not satisfy this heartbeat."
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  evaluation_periods  = 2
  datapoints_to_alarm = 2
  treat_missing_data  = "breaching"
  actions_enabled     = length(var.facts_alarm_actions) > 0
  alarm_actions       = var.facts_alarm_actions
  ok_actions          = var.facts_alarm_actions

  metric_query {
    id          = "success"
    return_data = false
    metric {
      namespace   = local.facts_metric_namespace
      metric_name = "Success"
      period      = 3600
      stat        = "Sum"
    }
  }
  metric_query {
    id          = "heartbeat"
    expression  = "FILL(success, 0)"
    label       = "Completed live runs"
    return_data = true
  }
}

resource "aws_cloudwatch_metric_alarm" "facts_failure_queue" {
  for_each            = aws_sqs_queue.facts_failure
  alarm_name          = "${local.facts_function_name}-${each.key}-queue"
  alarm_description   = "Campaign facts ${each.key} failures are waiting for investigation."
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = each.value.name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  actions_enabled     = length(var.facts_alarm_actions) > 0
  alarm_actions       = var.facts_alarm_actions
  ok_actions          = var.facts_alarm_actions
}
