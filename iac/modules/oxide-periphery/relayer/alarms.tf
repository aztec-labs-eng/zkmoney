# Liveness of the unit's hosts. The L1 observer alarms on the ClaimFPC's relay balance and on each relay request
# (../l1-observer/alarms.tf).
locals {
  alarm_actions = var.alarm_topic_arn == null ? [] : [var.alarm_topic_arn]
  hosts = merge(
    { relayer = { instance_id = aws_instance.relayer.id, disk_free_gb = var.disk_free_alarm_gb, prefix = local.name, what = "relayer" } },
    # The prover's data volume alarms at a tenth free.
    var.prover == null ? {} : { prover = { instance_id = aws_instance.prover[0].id, disk_free_gb = var.prover.data_volume_gb / 10, prefix = "${local.name}-prover", what = "prover node" } },
  )
}

resource "aws_cloudwatch_metric_alarm" "instance" {
  for_each = local.hosts

  alarm_name          = "${each.value.prefix}-instance-status"
  namespace           = "AWS/EC2"
  metric_name         = "StatusCheckFailed"
  dimensions          = { InstanceId = each.value.instance_id }
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 2
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_description   = "An EC2 status check of the ${each.value.what} host failed. No data is not a breach, because a new instance sends no data for about 6 minutes. The process-unhealthy alarm detects a stopped host."
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}

resource "aws_cloudwatch_metric_alarm" "healthy" {
  for_each = local.hosts

  alarm_name          = "${each.value.prefix}-process-unhealthy"
  namespace           = local.metrics_namespace
  metric_name         = "Healthy"
  dimensions          = { Environment = var.environment, InstanceId = each.value.instance_id }
  statistic           = "Minimum"
  period              = 60
  evaluation_periods  = 3
  threshold           = 1
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching"
  alarm_description   = "A service of the ${each.value.what} host is not running, its volume is not mounted, or the host reports nothing. A prover node also counts as unhealthy while its RPC does not answer, such as during its first sync. A host starts with its services stopped: the release workflow starts them."
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}

resource "aws_cloudwatch_metric_alarm" "disk_free" {
  for_each = local.hosts

  alarm_name          = "${each.value.prefix}-disk-low"
  namespace           = local.metrics_namespace
  metric_name         = "DiskFreeBytes"
  dimensions          = { Environment = var.environment, InstanceId = each.value.instance_id }
  statistic           = "Minimum"
  period              = 60
  evaluation_periods  = 3
  threshold           = each.value.disk_free_gb * 1024 * 1024 * 1024
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching"
  alarm_description   = "The volume of the ${each.value.what} host has less than ${each.value.disk_free_gb} GiB free."
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}

resource "aws_cloudwatch_metric_alarm" "poll_failing" {
  alarm_name          = "${local.name}-poll-failing"
  namespace           = local.metrics_namespace
  metric_name         = aws_cloudwatch_log_metric_filter.errors.metric_transformation[0].name
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 3
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_description   = "The relayer logged an error in each of the last three 5-minute periods. Its poll logs one whenever it fails, so the relayer cannot read its Aztec node or its L1 RPC. A failed start of a proof is only a warning, which this alarm does not count. Read the errors in ${aws_cloudwatch_log_group.relayer.name}."
  alarm_actions       = local.alarm_actions
  ok_actions          = local.alarm_actions
}
