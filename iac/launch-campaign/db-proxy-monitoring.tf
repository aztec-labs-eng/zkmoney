locals {
  db_proxy_alarm_actions = var.rds_proxy_alarm_sns_topic_arn == null ? [] : [var.rds_proxy_alarm_sns_topic_arn]
}

resource "aws_cloudwatch_metric_alarm" "db_proxy_unavailable" {
  count               = local.rds_proxy_enabled ? 1 : 0
  alarm_name          = "launch-campaign-db-proxy-unavailable-${var.environment}"
  alarm_description   = "RDS Proxy target availability dropped below 99 percent."
  namespace           = "AWS/RDS"
  metric_name         = "AvailabilityPercentage"
  comparison_operator = "LessThanThreshold"
  statistic           = "Average"
  threshold           = 99
  period              = 60
  evaluation_periods  = 2
  datapoints_to_alarm = 2
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.db_proxy_alarm_actions
  ok_actions          = local.db_proxy_alarm_actions

  dimensions = {
    ProxyName   = aws_db_proxy.campaign[0].name
    TargetGroup = "default"
    TargetRole  = "READ_WRITE"
  }
}

resource "aws_cloudwatch_metric_alarm" "db_proxy_auth_failures" {
  count               = local.rds_proxy_enabled ? 1 : 0
  alarm_name          = "launch-campaign-db-proxy-auth-failures-${var.environment}"
  alarm_description   = "A client failed RDS Proxy IAM authentication or TLS setup."
  namespace           = "AWS/RDS"
  metric_name         = "ClientConnectionsSetupFailedAuth"
  comparison_operator = "GreaterThanOrEqualToThreshold"
  statistic           = "Sum"
  threshold           = 1
  period              = 300
  evaluation_periods  = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.db_proxy_alarm_actions
  ok_actions          = local.db_proxy_alarm_actions
  dimensions          = { ProxyName = aws_db_proxy.campaign[0].name }
}

resource "aws_cloudwatch_metric_alarm" "db_proxy_plaintext_clients" {
  count               = local.rds_proxy_enabled ? 1 : 0
  alarm_name          = "launch-campaign-db-proxy-plaintext-clients-${var.environment}"
  alarm_description   = "An established RDS Proxy client connection lacks TLS."
  namespace           = "AWS/RDS"
  metric_name         = "ClientConnectionsNoTLS"
  comparison_operator = "GreaterThanOrEqualToThreshold"
  statistic           = "Sum"
  threshold           = 1
  period              = 60
  evaluation_periods  = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.db_proxy_alarm_actions
  ok_actions          = local.db_proxy_alarm_actions
  dimensions          = { ProxyName = aws_db_proxy.campaign[0].name }
}

resource "aws_cloudwatch_metric_alarm" "db_proxy_database_failures" {
  count               = local.rds_proxy_enabled ? 1 : 0
  alarm_name          = "launch-campaign-db-proxy-database-failures-${var.environment}"
  alarm_description   = "RDS Proxy failed to establish a database connection."
  namespace           = "AWS/RDS"
  metric_name         = "DatabaseConnectionsSetupFailed"
  comparison_operator = "GreaterThanOrEqualToThreshold"
  statistic           = "Sum"
  threshold           = 1
  period              = 300
  evaluation_periods  = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.db_proxy_alarm_actions
  ok_actions          = local.db_proxy_alarm_actions
  dimensions          = { ProxyName = aws_db_proxy.campaign[0].name }
}

resource "aws_cloudwatch_metric_alarm" "db_proxy_borrow_latency" {
  count               = local.rds_proxy_enabled ? 1 : 0
  alarm_name          = "launch-campaign-db-proxy-borrow-latency-${var.environment}"
  alarm_description   = "Average connection borrow latency exceeded one second."
  namespace           = "AWS/RDS"
  metric_name         = "DatabaseConnectionsBorrowLatency"
  comparison_operator = "GreaterThanThreshold"
  statistic           = "Average"
  threshold           = 1000000
  period              = 60
  evaluation_periods  = 3
  datapoints_to_alarm = 2
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.db_proxy_alarm_actions
  ok_actions          = local.db_proxy_alarm_actions
  dimensions          = { ProxyName = aws_db_proxy.campaign[0].name }
}

resource "aws_cloudwatch_metric_alarm" "db_proxy_saturation" {
  count               = local.rds_proxy_enabled ? 1 : 0
  alarm_name          = "launch-campaign-db-proxy-saturation-${var.environment}"
  alarm_description   = "RDS Proxy is using over 80 percent of allowed database connections."
  comparison_operator = "GreaterThanThreshold"
  threshold           = 80
  evaluation_periods  = 3
  datapoints_to_alarm = 2
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.db_proxy_alarm_actions
  ok_actions          = local.db_proxy_alarm_actions

  metric_query {
    id          = "saturation"
    expression  = "100 * connections / allowed"
    label       = "Database connection saturation"
    return_data = true
  }

  metric_query {
    id          = "connections"
    return_data = false
    metric {
      namespace   = "AWS/RDS"
      metric_name = "DatabaseConnections"
      period      = 60
      stat        = "Sum"
      dimensions  = { ProxyName = aws_db_proxy.campaign[0].name }
    }
  }

  metric_query {
    id          = "allowed"
    return_data = false
    metric {
      namespace   = "AWS/RDS"
      metric_name = "MaxDatabaseConnectionsAllowed"
      period      = 60
      stat        = "Sum"
      dimensions  = { ProxyName = aws_db_proxy.campaign[0].name }
    }
  }
}

resource "aws_cloudwatch_metric_alarm" "db_proxy_session_pinning" {
  count               = local.rds_proxy_enabled ? 1 : 0
  alarm_name          = "launch-campaign-db-proxy-session-pinning-${var.environment}"
  alarm_description   = "More than two database connections stayed session-pinned."
  namespace           = "AWS/RDS"
  metric_name         = "DatabaseConnectionsCurrentlySessionPinned"
  comparison_operator = "GreaterThanThreshold"
  statistic           = "Sum"
  threshold           = 2
  period              = 60
  evaluation_periods  = 5
  datapoints_to_alarm = 5
  treat_missing_data  = "notBreaching"
  alarm_actions       = local.db_proxy_alarm_actions
  ok_actions          = local.db_proxy_alarm_actions
  dimensions          = { ProxyName = aws_db_proxy.campaign[0].name }
}

resource "aws_cloudwatch_dashboard" "db_proxy" {
  count          = local.rds_proxy_enabled ? 1 : 0
  dashboard_name = "launch-campaign-db-proxy-${var.environment}"
  dashboard_body = jsonencode({
    widgets = [
      {
        type   = "metric"
        width  = 12
        height = 6
        properties = {
          title  = "Client connections and failures"
          region = var.aws_region
          period = 60
          stat   = "Sum"
          metrics = [
            ["AWS/RDS", "ClientConnections", "ProxyName", aws_db_proxy.campaign[0].name],
            [".", "ClientConnectionsSetupFailedAuth", ".", "."],
            [".", "ClientConnectionsNoTLS", ".", "."],
          ]
        }
      },
      {
        type   = "metric"
        width  = 12
        height = 6
        properties = {
          title  = "Database connections"
          region = var.aws_region
          period = 60
          stat   = "Sum"
          metrics = [
            ["AWS/RDS", "DatabaseConnections", "ProxyName", aws_db_proxy.campaign[0].name],
            [".", "MaxDatabaseConnectionsAllowed", ".", "."],
            [".", "DatabaseConnectionsCurrentlyBorrowed", ".", "."],
            [".", "DatabaseConnectionsCurrentlySessionPinned", ".", "."],
          ]
        }
      },
      {
        type   = "metric"
        width  = 12
        height = 6
        properties = {
          title  = "Borrow latency (microseconds)"
          region = var.aws_region
          period = 60
          stat   = "Average"
          metrics = [
            ["AWS/RDS", "DatabaseConnectionsBorrowLatency", "ProxyName", aws_db_proxy.campaign[0].name],
          ]
        }
      },
      {
        type   = "alarm"
        width  = 12
        height = 6
        properties = {
          title = "Proxy alarms"
          alarms = [
            aws_cloudwatch_metric_alarm.db_proxy_unavailable[0].arn,
            aws_cloudwatch_metric_alarm.db_proxy_auth_failures[0].arn,
            aws_cloudwatch_metric_alarm.db_proxy_plaintext_clients[0].arn,
            aws_cloudwatch_metric_alarm.db_proxy_database_failures[0].arn,
            aws_cloudwatch_metric_alarm.db_proxy_borrow_latency[0].arn,
            aws_cloudwatch_metric_alarm.db_proxy_saturation[0].arn,
            aws_cloudwatch_metric_alarm.db_proxy_session_pinning[0].arn,
          ]
        }
      },
    ]
  })
}
