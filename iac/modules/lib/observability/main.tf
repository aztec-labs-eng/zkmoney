data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}
data "aws_region" "current" {}

locals {
  alert_topic_name       = "${var.name_prefix}-alerts"
  alert_topic_arn        = "arn:${data.aws_partition.current.partition}:sns:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:${local.alert_topic_name}"
  notification_topic_arn = coalesce(var.notification_topic_arn, aws_sns_topic.alerts.arn)
  alarm_arn              = "arn:${data.aws_partition.current.partition}:cloudwatch:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:alarm:${var.name_prefix}-*"
}

data "aws_iam_policy_document" "alerts_key" {
  statement {
    sid       = "AccountAdministration"
    actions   = ["kms:*"]
    resources = ["*"]

    principals {
      type        = "AWS"
      identifiers = ["arn:${data.aws_partition.current.partition}:iam::${data.aws_caller_identity.current.account_id}:root"]
    }
  }

  # No source conditions: SNS makes this call on the publisher's behalf and AWS documents none for it.
  # The topic policy is what scopes publishers.
  statement {
    sid       = "CloudWatchAlarmPublish"
    actions   = ["kms:Decrypt", "kms:GenerateDataKey*"]
    resources = ["*"]

    principals {
      type        = "Service"
      identifiers = ["cloudwatch.amazonaws.com"]
    }
  }

  dynamic "statement" {
    for_each = length(var.rds_event_subscriptions) == 0 ? [] : [true]

    content {
      sid       = "RdsEventPublish"
      actions   = ["kms:Decrypt", "kms:GenerateDataKey*"]
      resources = ["*"]

      principals {
        type        = "Service"
        identifiers = ["events.rds.amazonaws.com"]
      }
    }
  }

  statement {
    sid       = "SnsEncryption"
    actions   = ["kms:Decrypt", "kms:GenerateDataKey*"]
    resources = ["*"]

    principals {
      type        = "Service"
      identifiers = ["sns.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "kms:EncryptionContext:aws:sns:topicArn"
      values   = [local.alert_topic_arn]
    }
  }
}

resource "aws_kms_key" "alerts" {
  description             = "Encrypts ${local.alert_topic_name} notifications."
  enable_key_rotation     = true
  deletion_window_in_days = 30
  policy                  = data.aws_iam_policy_document.alerts_key.json
  tags                    = var.tags
}

resource "aws_kms_alias" "alerts" {
  name          = "alias/${local.alert_topic_name}"
  target_key_id = aws_kms_key.alerts.key_id
}

resource "aws_sns_topic" "alerts" {
  name              = local.alert_topic_name
  display_name      = "${var.name_prefix} alerts"
  kms_master_key_id = aws_kms_key.alerts.arn
  tags              = var.tags
}

data "aws_iam_policy_document" "alerts" {
  statement {
    sid = "AccountAdministration"
    actions = [
      "sns:GetTopicAttributes",
      "sns:SetTopicAttributes",
      "sns:AddPermission",
      "sns:RemovePermission",
      "sns:DeleteTopic",
      "sns:Subscribe",
      "sns:ListSubscriptionsByTopic",
      "sns:Publish",
    ]
    resources = [aws_sns_topic.alerts.arn]

    principals {
      type        = "AWS"
      identifiers = ["arn:${data.aws_partition.current.partition}:iam::${data.aws_caller_identity.current.account_id}:root"]
    }
  }

  statement {
    sid       = "CloudWatchAlarmPublish"
    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.alerts.arn]

    principals {
      type        = "Service"
      identifiers = ["cloudwatch.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }

    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values   = [local.alarm_arn]
    }
  }

  dynamic "statement" {
    for_each = length(var.rds_event_subscriptions) == 0 ? [] : [true]

    content {
      sid       = "RdsEventPublish"
      actions   = ["sns:Publish"]
      resources = [aws_sns_topic.alerts.arn]

      principals {
        type        = "Service"
        identifiers = ["events.rds.amazonaws.com"]
      }

      condition {
        test     = "StringEquals"
        variable = "aws:SourceAccount"
        values   = [data.aws_caller_identity.current.account_id]
      }
    }
  }
}

resource "aws_sns_topic_policy" "alerts" {
  arn    = aws_sns_topic.alerts.arn
  policy = data.aws_iam_policy_document.alerts.json
}

# RDS verifies publish access at creation, so the topic policy must land first.
resource "aws_db_event_subscription" "this" {
  for_each = var.rds_event_subscriptions

  name             = "${var.name_prefix}-${each.key}"
  sns_topic        = local.notification_topic_arn
  source_type      = "db-instance"
  source_ids       = each.value.source_ids
  event_categories = each.value.event_categories
  enabled          = var.actions_enabled
  tags             = var.tags

  depends_on = [aws_sns_topic_policy.alerts]
}

resource "aws_cloudwatch_log_metric_filter" "this" {
  for_each = var.log_metric_filters

  name           = "${var.name_prefix}-${each.key}"
  log_group_name = each.value.log_group_name
  pattern        = each.value.pattern

  metric_transformation {
    name          = each.value.metric_name
    namespace     = each.value.namespace
    value         = each.value.value
    default_value = each.value.default_value
    unit          = each.value.unit
  }
}

resource "aws_cloudwatch_metric_alarm" "this" {
  for_each = var.alarms

  alarm_name = "${var.name_prefix}-${each.key}"
  alarm_description = join(" ", compact([
    "[${upper(each.value.severity)}] ${each.value.description}",
    each.value.runbook_url == "" ? "" : "Runbook: ${each.value.runbook_url}",
  ]))

  namespace           = length(each.value.metric_queries) == 0 ? each.value.namespace : null
  metric_name         = length(each.value.metric_queries) == 0 ? each.value.metric_name : null
  dimensions          = length(each.value.metric_queries) == 0 ? each.value.dimensions : null
  statistic           = length(each.value.metric_queries) == 0 && each.value.extended_statistic == null ? each.value.statistic : null
  extended_statistic  = length(each.value.metric_queries) == 0 ? each.value.extended_statistic : null
  comparison_operator = each.value.comparison_operator
  threshold           = each.value.threshold
  period              = length(each.value.metric_queries) == 0 ? each.value.period : null
  evaluation_periods  = each.value.evaluation_periods
  datapoints_to_alarm = each.value.datapoints_to_alarm
  treat_missing_data  = each.value.treat_missing_data
  unit                = each.value.unit

  dynamic "metric_query" {
    for_each = each.value.metric_queries

    content {
      id          = metric_query.value.id
      expression  = metric_query.value.expression
      label       = metric_query.value.label
      return_data = metric_query.value.return_data

      dynamic "metric" {
        for_each = metric_query.value.metric == null ? [] : [metric_query.value.metric]

        content {
          namespace   = metric.value.namespace
          metric_name = metric.value.metric_name
          dimensions  = metric.value.dimensions
          period      = metric.value.period
          stat        = metric.value.stat
          unit        = metric.value.unit
        }
      }
    }
  }

  actions_enabled           = var.actions_enabled
  alarm_actions             = [local.notification_topic_arn]
  ok_actions                = var.notify_recovery ? [local.notification_topic_arn] : []
  insufficient_data_actions = []

  tags = merge(
    var.tags,
    {
      severity = each.value.severity
      service  = each.value.service
    },
    each.value.runbook_url == "" ? {} : { runbook = each.value.runbook_url },
  )

  depends_on = [aws_sns_topic_policy.alerts, aws_cloudwatch_log_metric_filter.this]
}

locals {
  dashboard_alarm_arns = concat([for alarm in aws_cloudwatch_metric_alarm.this : alarm.arn], var.dashboard_alarm_arns)

  alarm_widget = length(local.dashboard_alarm_arns) == 0 ? [] : [{
    type   = "alarm"
    width  = 24
    height = 6
    properties = {
      title  = "Active alarms"
      alarms = local.dashboard_alarm_arns
      sortBy = "stateUpdatedTimestamp"
    }
  }]
}

resource "aws_cloudwatch_dashboard" "this" {
  count = var.create_dashboard ? 1 : 0

  dashboard_name = var.dashboard_name
  dashboard_body = jsonencode({ widgets = concat(local.alarm_widget, var.dashboard_widgets) })
}
