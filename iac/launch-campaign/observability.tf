locals {
  observability_enabled = contains(["staging", "prod"], var.environment)
  observability_tags = {
    component   = "observability"
    environment = var.environment
  }

  campaign_core_alarms = {
    api-errors = {
      description         = "The campaign API failed at least five invocations within five minutes."
      namespace           = "AWS/Lambda"
      metric_name         = "Errors"
      dimensions          = { FunctionName = aws_lambda_function.api.function_name }
      statistic           = "Sum"
      comparison_operator = "GreaterThanOrEqualToThreshold"
      threshold           = 5
      period              = 300
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      treat_missing_data  = "notBreaching"
      severity            = "critical"
      service             = "launch-campaign-api"
    }
    api-throttled = {
      description         = "The campaign API was throttled during two consecutive periods."
      namespace           = "AWS/Lambda"
      metric_name         = "Throttles"
      dimensions          = { FunctionName = aws_lambda_function.api.function_name }
      statistic           = "Sum"
      comparison_operator = "GreaterThanThreshold"
      threshold           = 0
      period              = 60
      evaluation_periods  = 2
      datapoints_to_alarm = 2
      treat_missing_data  = "notBreaching"
      severity            = "critical"
      service             = "launch-campaign-api"
    }
    # DIFF re-arms on each arrival; a backlog alarm would sit in ALARM for the DLQ's 14-day retention.
    push-dead-lettered = {
      description         = "A campaign push notification exhausted all delivery retries in the last minute."
      comparison_operator = "GreaterThanThreshold"
      threshold           = 0
      period              = 60
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      treat_missing_data  = "notBreaching"
      severity            = "critical"
      service             = "launch-campaign-push"
      metric_queries = [
        {
          id          = "backlog"
          return_data = false
          metric = {
            namespace   = "AWS/SQS"
            metric_name = "ApproximateNumberOfMessagesVisible"
            dimensions  = { QueueName = aws_sqs_queue.push_dlq.name }
            period      = 60
            stat        = "Maximum"
          }
        },
        {
          id          = "arrivals"
          expression  = "DIFF(backlog)"
          label       = "Newly dead-lettered"
          return_data = true
        },
      ]
    }
    # A broadcast wave ages the queue while still deleting; aging with zero deletes means the worker is stuck.
    push-queue-stalled = {
      description         = "Campaign push messages waited over five minutes while the worker deleted nothing."
      comparison_operator = "GreaterThanOrEqualToThreshold"
      threshold           = 1
      period              = 300
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      treat_missing_data  = "notBreaching"
      severity            = "critical"
      service             = "launch-campaign-push"
      metric_queries = [
        {
          id          = "age"
          return_data = false
          metric = {
            namespace   = "AWS/SQS"
            metric_name = "ApproximateAgeOfOldestMessage"
            dimensions  = { QueueName = aws_sqs_queue.push.name }
            period      = 300
            stat        = "Maximum"
          }
        },
        {
          id          = "deleted"
          return_data = false
          metric = {
            namespace   = "AWS/SQS"
            metric_name = "NumberOfMessagesDeleted"
            dimensions  = { QueueName = aws_sqs_queue.push.name }
            period      = 300
            stat        = "Sum"
          }
        },
        {
          id          = "stalled"
          expression  = "IF(age > 300 AND FILL(deleted, 0) == 0, 1, 0)"
          label       = "Queue aging without deletes"
          return_data = true
        },
      ]
    }
    api-gateway-5xx = {
      description         = "The campaign API returned at least five server errors within five minutes."
      namespace           = "AWS/ApiGateway"
      metric_name         = "5xx"
      dimensions          = { ApiId = aws_apigatewayv2_api.api.id, Stage = aws_apigatewayv2_stage.api_default.name }
      statistic           = "Sum"
      comparison_operator = "GreaterThanOrEqualToThreshold"
      threshold           = 5
      period              = 300
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = "launch-campaign-api"
    }
    api-integration-latency = {
      description         = "Campaign API integration p95 exceeded fifteen seconds for fifteen minutes."
      namespace           = "AWS/ApiGateway"
      metric_name         = "IntegrationLatency"
      dimensions          = { ApiId = aws_apigatewayv2_api.api.id, Stage = aws_apigatewayv2_stage.api_default.name }
      extended_statistic  = "p95"
      comparison_operator = "GreaterThanThreshold"
      threshold           = 15000
      period              = 300
      evaluation_periods  = 3
      datapoints_to_alarm = 3
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = "launch-campaign-api"
    }
    authorizer-errors = {
      description         = "The campaign origin authorizer failed at least three invocations."
      namespace           = "AWS/Lambda"
      metric_name         = "Errors"
      dimensions          = { FunctionName = aws_lambda_function.authorizer.function_name }
      statistic           = "Sum"
      comparison_operator = "GreaterThanOrEqualToThreshold"
      threshold           = 3
      period              = 300
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = "launch-campaign-authorizer"
    }
    push-worker-errors = {
      description         = "The campaign push worker failed at least three invocations."
      namespace           = "AWS/Lambda"
      metric_name         = "Errors"
      dimensions          = { FunctionName = aws_lambda_function.push_worker.function_name }
      statistic           = "Sum"
      comparison_operator = "GreaterThanOrEqualToThreshold"
      threshold           = 3
      period              = 300
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = "launch-campaign-push"
    }
  }

  campaign_facts_alarms = { for name, alarm in {
    facts-worker-errors = {
      description         = "The campaign facts worker failed an invocation."
      namespace           = "AWS/Lambda"
      metric_name         = "Errors"
      dimensions          = { FunctionName = one(aws_lambda_function.facts[*].function_name) }
      statistic           = "Sum"
      comparison_operator = "GreaterThanThreshold"
      threshold           = 0
      period              = 300
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      treat_missing_data  = "notBreaching"
      severity            = "critical"
      service             = "launch-campaign-facts"
    }
    facts-failure-queue = {
      description         = "A campaign facts event reached the failure queue."
      comparison_operator = "GreaterThanThreshold"
      threshold           = 0
      period              = 60
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      treat_missing_data  = "notBreaching"
      severity            = "critical"
      service             = "launch-campaign-facts"
      metric_queries = [
        {
          id          = "backlog"
          return_data = false
          metric = {
            namespace   = "AWS/SQS"
            metric_name = "ApproximateNumberOfMessagesVisible"
            dimensions  = { QueueName = one(aws_sqs_queue.facts_failure[*].name) }
            period      = 60
            stat        = "Maximum"
          }
        },
        {
          id          = "arrivals"
          expression  = "DIFF(backlog)"
          label       = "New facts failures"
          return_data = true
        },
      ]
    }
    facts-worker-absent = {
      description         = "No campaign facts worker invocation arrived for two hours."
      namespace           = "AWS/Lambda"
      metric_name         = "Invocations"
      dimensions          = { FunctionName = one(aws_lambda_function.facts[*].function_name) }
      statistic           = "Sum"
      comparison_operator = "LessThanThreshold"
      threshold           = 1
      period              = 3600
      evaluation_periods  = 2
      datapoints_to_alarm = 2
      treat_missing_data  = "breaching"
      severity            = "critical"
      service             = "launch-campaign-facts"
    }
  } : name => alarm if local.facts_enabled && (name != "facts-worker-absent" || local.facts_schedule_enabled) }

  # 80 percent of each class's default max_connections. Another class fails here until its threshold is derived.
  rds_connections_warning = local.rds_enabled ? { "db.t3.micro" = 70, "db.t4g.micro" = 70, "db.m7g.large" = 665, "db.m7g.xlarge" = 1340 }[local.rds_instance_class] : null

  campaign_database_alarms = local.rds_enabled ? {
    database-storage-low = {
      description         = "The campaign database stayed under 1 GiB free storage for fifteen minutes; autoscaling did not recover it."
      namespace           = "AWS/RDS"
      metric_name         = "FreeStorageSpace"
      dimensions          = { DBInstanceIdentifier = aws_db_instance.campaign[0].identifier }
      statistic           = "Minimum"
      comparison_operator = "LessThanThreshold"
      threshold           = 1073741824
      period              = 300
      evaluation_periods  = 3
      datapoints_to_alarm = 3
      treat_missing_data  = "notBreaching"
      severity            = "critical"
      service             = "launch-campaign-database"
    }
    database-cpu-high = {
      description         = "The campaign database CPU exceeded 90 percent for fifteen minutes."
      namespace           = "AWS/RDS"
      metric_name         = "CPUUtilization"
      dimensions          = { DBInstanceIdentifier = aws_db_instance.campaign[0].identifier }
      statistic           = "Average"
      comparison_operator = "GreaterThanThreshold"
      threshold           = 90
      period              = 300
      evaluation_periods  = 3
      datapoints_to_alarm = 3
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = "launch-campaign-database"
    }
    database-memory-low = {
      description         = "The campaign database had less than 100 MiB freeable memory for fifteen minutes."
      namespace           = "AWS/RDS"
      metric_name         = "FreeableMemory"
      dimensions          = { DBInstanceIdentifier = aws_db_instance.campaign[0].identifier }
      statistic           = "Minimum"
      comparison_operator = "LessThanThreshold"
      threshold           = 104857600
      period              = 300
      evaluation_periods  = 3
      datapoints_to_alarm = 3
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = "launch-campaign-database"
    }
    database-connections-high = {
      description         = "The campaign database held over 80 percent of its ${local.rds_instance_class} connection limit for fifteen minutes."
      namespace           = "AWS/RDS"
      metric_name         = "DatabaseConnections"
      dimensions          = { DBInstanceIdentifier = aws_db_instance.campaign[0].identifier }
      statistic           = "Average"
      comparison_operator = "GreaterThanThreshold"
      threshold           = local.rds_connections_warning
      period              = 300
      evaluation_periods  = 3
      datapoints_to_alarm = 3
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = "launch-campaign-database"
    }
  } : {}

  # Two conditionals: one metric-math and one plain alarm cannot share a single conditional map.
  campaign_proxy_alarms = merge(
    local.rds_proxy_enabled ? {
      database-proxy-borrow-latency = {
        description         = "The campaign RDS Proxy took over one second to hand out connections for fifteen minutes."
        namespace           = "AWS/RDS"
        metric_name         = "DatabaseConnectionsBorrowLatency"
        dimensions          = { ProxyName = aws_db_proxy.campaign[0].name }
        statistic           = "Average"
        comparison_operator = "GreaterThanThreshold"
        threshold           = 1000000
        period              = 300
        evaluation_periods  = 3
        datapoints_to_alarm = 3
        treat_missing_data  = "notBreaching"
        severity            = "warning"
        service             = "launch-campaign-database"
      }
    } : {},
    # A pinned session bypasses multiplexing; once most of the pool is pinned the proxy adds latency for nothing.
    local.rds_proxy_enabled ? {
      database-proxy-pinned = {
        description         = "Over half of the campaign RDS Proxy pool stayed session-pinned for fifteen minutes."
        comparison_operator = "GreaterThanThreshold"
        threshold           = 50
        period              = 300
        evaluation_periods  = 3
        datapoints_to_alarm = 3
        treat_missing_data  = "notBreaching"
        severity            = "warning"
        service             = "launch-campaign-database"
        metric_queries = [
          {
            id          = "pinned"
            return_data = false
            metric = {
              namespace   = "AWS/RDS"
              metric_name = "DatabaseConnectionsCurrentlySessionPinned"
              dimensions  = { ProxyName = aws_db_proxy.campaign[0].name }
              period      = 300
              stat        = "Maximum"
            }
          },
          {
            id          = "allowed"
            return_data = false
            metric = {
              namespace   = "AWS/RDS"
              metric_name = "MaxDatabaseConnectionsAllowed"
              dimensions  = { ProxyName = aws_db_proxy.campaign[0].name }
              period      = 300
              stat        = "Maximum"
            }
          },
          {
            id          = "pinned_pct"
            expression  = "IF(allowed > 0, 100 * pinned / allowed, 0)"
            label       = "Pinned share of pool"
            return_data = true
          },
        ]
      }
    } : {},
  )

  # CloudFront metrics exist only in us-east-1. Staging and prod run there, so the alarm joins the regional
  # set; any other region gets its own us-east-1 alarm set below, as app-tier does for the web wallet.
  campaign_edge_alarms = {
    cloudfront-5xx-rate = {
      description         = "Campaign CloudFront 5xx rate exceeded two percent with at least twenty requests."
      comparison_operator = "GreaterThanThreshold"
      threshold           = 2
      period              = 300
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = "launch-campaign-web"
      metric_queries = [
        {
          id          = "requests"
          return_data = false
          metric = {
            namespace   = "AWS/CloudFront"
            metric_name = "Requests"
            dimensions  = { DistributionId = aws_cloudfront_distribution.frontend.id, Region = "Global" }
            period      = 300
            stat        = "Sum"
          }
        },
        {
          id          = "error_rate"
          return_data = false
          metric = {
            namespace   = "AWS/CloudFront"
            metric_name = "5xxErrorRate"
            dimensions  = { DistributionId = aws_cloudfront_distribution.frontend.id, Region = "Global" }
            period      = 300
            stat        = "Average"
          }
        },
        {
          id          = "qualified_rate"
          expression  = "IF(requests >= 20, error_rate, 0)"
          label       = "5xx rate with request floor"
          return_data = true
        },
      ]
    }
  }
  campaign_edge_in_region = local.region == "us-east-1"

  campaign_alarms = merge(
    local.campaign_core_alarms,
    local.campaign_facts_alarms,
    local.campaign_database_alarms,
    local.campaign_proxy_alarms,
    local.campaign_edge_in_region ? local.campaign_edge_alarms : {},
  )

  campaign_dashboard_widgets = concat([
    {
      type = "metric", width = 12, height = 7,
      properties = {
        title = "Campaign edge", region = "us-east-1", period = 300, view = "timeSeries", stacked = false,
        metrics = [
          ["AWS/CloudFront", "Requests", "DistributionId", aws_cloudfront_distribution.frontend.id, "Region", "Global", { label = "Requests", stat = "Sum" }],
          ["AWS/CloudFront", "4xxErrorRate", "DistributionId", aws_cloudfront_distribution.frontend.id, "Region", "Global", { label = "4xx rate", stat = "Average", yAxis = "right" }],
          ["AWS/CloudFront", "5xxErrorRate", "DistributionId", aws_cloudfront_distribution.frontend.id, "Region", "Global", { label = "5xx rate", stat = "Average", yAxis = "right" }],
        ]
      }
    },
    {
      type = "metric", width = 12, height = 7,
      properties = {
        title = "Campaign WAF", region = "us-east-1", period = 300, view = "timeSeries", stacked = false,
        metrics = [
          ["AWS/WAFV2", "AllowedRequests", "WebACL", module.waf.web_acl_name, "Rule", "ALL", { label = "Allowed", stat = "Sum" }],
          ["AWS/WAFV2", "BlockedRequests", "WebACL", module.waf.web_acl_name, "Rule", "ALL", { label = "Blocked", stat = "Sum" }],
          ["AWS/WAFV2", "CountedRequests", "WebACL", module.waf.web_acl_name, "Rule", "ALL", { label = "Counted", stat = "Sum" }],
        ]
      }
    },
    {
      type = "metric", width = 24, height = 7,
      properties = {
        title = "Campaign API", region = local.region, period = 300, view = "timeSeries", stacked = false,
        metrics = [
          ["AWS/ApiGateway", "Count", "ApiId", aws_apigatewayv2_api.api.id, "Stage", aws_apigatewayv2_stage.api_default.name, { label = "Requests", stat = "Sum" }],
          ["AWS/ApiGateway", "4xx", "ApiId", aws_apigatewayv2_api.api.id, "Stage", aws_apigatewayv2_stage.api_default.name, { label = "4xx", stat = "Sum" }],
          ["AWS/ApiGateway", "5xx", "ApiId", aws_apigatewayv2_api.api.id, "Stage", aws_apigatewayv2_stage.api_default.name, { label = "5xx", stat = "Sum" }],
          ["AWS/ApiGateway", "IntegrationLatency", "ApiId", aws_apigatewayv2_api.api.id, "Stage", aws_apigatewayv2_stage.api_default.name, { label = "Integration p95", stat = "p95", yAxis = "right" }],
        ]
      }
    },
    {
      type = "metric", width = 12, height = 7,
      properties = {
        title = "Lambda health", region = local.region, period = 300, view = "timeSeries", stacked = false,
        metrics = [
          ["AWS/Lambda", "Invocations", "FunctionName", aws_lambda_function.api.function_name, { label = "API invocations", stat = "Sum" }],
          ["AWS/Lambda", "Errors", "FunctionName", aws_lambda_function.api.function_name, { label = "API errors", stat = "Sum" }],
          ["AWS/Lambda", "Throttles", "FunctionName", aws_lambda_function.api.function_name, { label = "API throttles", stat = "Sum" }],
          ["AWS/Lambda", "Duration", "FunctionName", aws_lambda_function.api.function_name, { label = "API duration p95", stat = "p95", yAxis = "right" }],
        ]
      }
    },
    {
      type = "metric", width = 12, height = 7,
      properties = {
        title = "Supporting Lambdas", region = local.region, period = 300, view = "timeSeries", stacked = false,
        metrics = [
          ["AWS/Lambda", "Invocations", "FunctionName", aws_lambda_function.authorizer.function_name, { label = "Authorizer invocations", stat = "Sum" }],
          ["AWS/Lambda", "Errors", "FunctionName", aws_lambda_function.authorizer.function_name, { label = "Authorizer errors", stat = "Sum" }],
          ["AWS/Lambda", "Invocations", "FunctionName", aws_lambda_function.push_worker.function_name, { label = "Push invocations", stat = "Sum" }],
          ["AWS/Lambda", "Errors", "FunctionName", aws_lambda_function.push_worker.function_name, { label = "Push errors", stat = "Sum" }],
          ["AWS/Lambda", "Invocations", "FunctionName", one(aws_lambda_function.facts[*].function_name), { label = "Facts invocations", stat = "Sum" }],
          ["AWS/Lambda", "Errors", "FunctionName", one(aws_lambda_function.facts[*].function_name), { label = "Facts errors", stat = "Sum" }],
          ["AWS/Lambda", "Duration", "FunctionName", one(aws_lambda_function.facts[*].function_name), { label = "Facts duration p95", stat = "p95", yAxis = "right" }],
        ]
      }
    },
    {
      type = "metric", width = 24, height = 7,
      properties = {
        title = "Push delivery", region = local.region, period = 300, view = "timeSeries", stacked = false,
        metrics = [
          ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.push.name, { label = "Queued", stat = "Maximum" }],
          ["AWS/SQS", "ApproximateAgeOfOldestMessage", "QueueName", aws_sqs_queue.push.name, { label = "Oldest seconds", stat = "Maximum", yAxis = "right" }],
          ["AWS/SQS", "NumberOfMessagesDeleted", "QueueName", aws_sqs_queue.push.name, { label = "Deleted", stat = "Sum" }],
          ["AWS/SQS", "ApproximateNumberOfMessagesVisible", "QueueName", aws_sqs_queue.push_dlq.name, { label = "Dead-lettered", stat = "Maximum" }],
        ]
      }
    },
    ], [for widget in [
      {
        type = "metric", width = 12, height = 7,
        properties = {
          title = "Campaign database capacity", region = local.region, period = 300, view = "timeSeries", stacked = false,
          metrics = [
            ["AWS/RDS", "FreeStorageSpace", "DBInstanceIdentifier", one(aws_db_instance.campaign[*].identifier), { label = "Free storage", stat = "Minimum" }],
            ["AWS/RDS", "FreeableMemory", "DBInstanceIdentifier", one(aws_db_instance.campaign[*].identifier), { label = "Freeable memory", stat = "Minimum" }],
          ]
        }
      },
      {
        type = "metric", width = 12, height = 7,
        properties = {
          title = "Campaign database load", region = local.region, period = 300, view = "timeSeries", stacked = false,
          metrics = [
            ["AWS/RDS", "CPUUtilization", "DBInstanceIdentifier", one(aws_db_instance.campaign[*].identifier), { label = "CPU", stat = "Average" }],
            ["AWS/RDS", "DatabaseConnections", "DBInstanceIdentifier", one(aws_db_instance.campaign[*].identifier), { label = "Connections", stat = "Average", yAxis = "right" }],
          ]
        }
      },
      ] : widget if local.rds_enabled], [for widget in [
      {
        type = "metric", width = 24, height = 7,
        properties = {
          title = "Campaign database proxy", region = local.region, period = 300, view = "timeSeries", stacked = false,
          metrics = [
            ["AWS/RDS", "ClientConnections", "ProxyName", one(aws_db_proxy.campaign[*].name), { label = "Client connections", stat = "Average" }],
            ["AWS/RDS", "DatabaseConnections", "ProxyName", one(aws_db_proxy.campaign[*].name), { label = "Database connections", stat = "Average" }],
            ["AWS/RDS", "MaxDatabaseConnectionsAllowed", "ProxyName", one(aws_db_proxy.campaign[*].name), { label = "Maximum allowed", stat = "Maximum" }],
            ["AWS/RDS", "DatabaseConnectionsCurrentlySessionPinned", "ProxyName", one(aws_db_proxy.campaign[*].name), { label = "Session pinned", stat = "Maximum" }],
            ["AWS/RDS", "DatabaseConnectionsBorrowLatency", "ProxyName", one(aws_db_proxy.campaign[*].name), { label = "Borrow latency", stat = "Average", yAxis = "right" }],
          ]
        }
      },
  ] : widget if local.rds_proxy_enabled])
}

data "aws_sns_topic" "prod_alerts_regional" {
  count = var.environment == "prod" ? 1 : 0
  name  = "obsidion-prod-alerts-${local.region}"
}

data "aws_sns_topic" "prod_alerts_edge" {
  count    = var.environment == "prod" && !local.campaign_edge_in_region ? 1 : 0
  provider = aws.us_east_1
  name     = "obsidion-prod-alerts-us-east-1"
}

module "campaign_observability" {
  count  = local.observability_enabled ? 1 : 0
  source = "../modules/lib/observability"

  name_prefix            = "launch-campaign-${var.environment}"
  dashboard_name         = "launch-campaign-${var.environment}-operations"
  dashboard_widgets      = local.campaign_dashboard_widgets
  actions_enabled        = var.environment == "prod"
  notification_topic_arn = one(data.aws_sns_topic.prod_alerts_regional[*].arn)
  alarms                 = local.campaign_alarms
  dashboard_alarm_arns   = try(values(module.campaign_edge_observability[0].alarm_arns), [])
  rds_event_subscriptions = local.rds_enabled ? {
    database-low-storage = {
      source_ids       = [aws_db_instance.campaign[0].identifier]
      event_categories = ["low storage"]
    }
  } : {}
  tags = local.observability_tags
}

module "campaign_edge_observability" {
  count  = local.observability_enabled && !local.campaign_edge_in_region ? 1 : 0
  source = "../modules/lib/observability"
  providers = {
    aws = aws.us_east_1
  }

  name_prefix            = "launch-campaign-${var.environment}-edge"
  create_dashboard       = false
  actions_enabled        = var.environment == "prod"
  notification_topic_arn = one(data.aws_sns_topic.prod_alerts_edge[*].arn)
  alarms                 = local.campaign_edge_alarms
  tags                   = local.observability_tags
}
