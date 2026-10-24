locals {
  observability_tags = {
    component   = "observability"
    environment = var.env
  }

  observable_ecs_services = merge(
    {
      account-service = {
        service_name            = module.account_service.service_name
        target_group_arn_suffix = module.account_service.target_group_arn_suffix
      }
    },
    var.enable_zkmoney_api ? {
      zkmoney-api = {
        service_name            = module.zkmoney_api[0].service_name
        target_group_arn_suffix = module.zkmoney_api[0].target_group_arn_suffix
      }
    } : {},
  )

  ecs_service_alarms = merge([for key, service in local.observable_ecs_services : {
    "${key}-tasks-missing" = {
      description         = "${key} has no running ECS task."
      namespace           = "ECS/ContainerInsights"
      metric_name         = "RunningTaskCount"
      dimensions          = { ClusterName = local.core.ecs_cluster_name, ServiceName = service.service_name }
      statistic           = "Minimum"
      comparison_operator = "LessThanThreshold"
      threshold           = 1
      period              = 60
      evaluation_periods  = 2
      datapoints_to_alarm = 2
      treat_missing_data  = "breaching"
      severity            = "critical"
      service             = key
    }
    "${key}-targets-unhealthy" = {
      description         = "${key} has no healthy ALB target."
      namespace           = "AWS/ApplicationELB"
      metric_name         = "HealthyHostCount"
      dimensions          = { LoadBalancer = local.core.alb_arn_suffix, TargetGroup = service.target_group_arn_suffix }
      statistic           = "Minimum"
      comparison_operator = "LessThanThreshold"
      threshold           = 1
      period              = 60
      evaluation_periods  = 2
      datapoints_to_alarm = 2
      treat_missing_data  = "breaching"
      severity            = "critical"
      service             = key
    }
    "${key}-target-5xx" = {
      description         = "${key} returned at least five server errors within five minutes."
      namespace           = "AWS/ApplicationELB"
      metric_name         = "HTTPCode_Target_5XX_Count"
      dimensions          = { LoadBalancer = local.core.alb_arn_suffix, TargetGroup = service.target_group_arn_suffix }
      statistic           = "Sum"
      comparison_operator = "GreaterThanOrEqualToThreshold"
      threshold           = 5
      period              = 300
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = key
    }
    "${key}-cpu-high" = {
      description         = "${key} CPU exceeded 85 percent for fifteen minutes."
      namespace           = "AWS/ECS"
      metric_name         = "CPUUtilization"
      dimensions          = { ClusterName = local.core.ecs_cluster_name, ServiceName = service.service_name }
      statistic           = "Average"
      comparison_operator = "GreaterThanThreshold"
      threshold           = 85
      period              = 300
      evaluation_periods  = 3
      datapoints_to_alarm = 3
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = key
    }
    "${key}-memory-high" = {
      description         = "${key} memory exceeded 85 percent for fifteen minutes."
      namespace           = "AWS/ECS"
      metric_name         = "MemoryUtilization"
      dimensions          = { ClusterName = local.core.ecs_cluster_name, ServiceName = service.service_name }
      statistic           = "Average"
      comparison_operator = "GreaterThanThreshold"
      threshold           = 85
      period              = 300
      evaluation_periods  = 3
      datapoints_to_alarm = 3
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = key
    }
  }]...)

  alb_alarms = {
    alb-5xx = {
      description         = "The backend load balancer itself returned at least five 5xx responses within five minutes."
      namespace           = "AWS/ApplicationELB"
      metric_name         = "HTTPCode_ELB_5XX_Count"
      dimensions          = { LoadBalancer = local.core.alb_arn_suffix }
      statistic           = "Sum"
      comparison_operator = "GreaterThanOrEqualToThreshold"
      threshold           = 5
      period              = 300
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = "backend-alb"
    }
  }

  # Class-specific connection warnings; m7g.large is 80 percent of its measured 832.
  rds_connections_warning = { "db.t4g.micro" = 70, "db.t4g.small" = 158, "db.t4g.medium" = 300, "db.m7g.large" = 665 }[var.db_instance_class]

  database_alarms = {
    database-storage-low = {
      description         = "The backend database stayed under 1 GiB free storage for fifteen minutes; autoscaling did not recover it."
      namespace           = "AWS/RDS"
      metric_name         = "FreeStorageSpace"
      dimensions          = { DBInstanceIdentifier = local.core.rds_identifier }
      statistic           = "Minimum"
      comparison_operator = "LessThanThreshold"
      threshold           = 1073741824
      period              = 300
      evaluation_periods  = 3
      datapoints_to_alarm = 3
      treat_missing_data  = "notBreaching"
      severity            = "critical"
      service             = "backend-database"
    }
    database-cpu-high = {
      description         = "The backend database CPU exceeded 90 percent for fifteen minutes."
      namespace           = "AWS/RDS"
      metric_name         = "CPUUtilization"
      dimensions          = { DBInstanceIdentifier = local.core.rds_identifier }
      statistic           = "Average"
      comparison_operator = "GreaterThanThreshold"
      threshold           = 90
      period              = 300
      evaluation_periods  = 3
      datapoints_to_alarm = 3
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = "backend-database"
    }
    database-memory-low = {
      description         = "The backend database had less than 100 MiB freeable memory for fifteen minutes."
      namespace           = "AWS/RDS"
      metric_name         = "FreeableMemory"
      dimensions          = { DBInstanceIdentifier = local.core.rds_identifier }
      statistic           = "Minimum"
      comparison_operator = "LessThanThreshold"
      threshold           = 104857600
      period              = 300
      evaluation_periods  = 3
      datapoints_to_alarm = 3
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = "backend-database"
    }
    database-connections-high = {
      description         = "The backend database held over ${local.rds_connections_warning} connections for fifteen minutes."
      namespace           = "AWS/RDS"
      metric_name         = "DatabaseConnections"
      dimensions          = { DBInstanceIdentifier = local.core.rds_identifier }
      statistic           = "Average"
      comparison_operator = "GreaterThanThreshold"
      threshold           = local.rds_connections_warning
      period              = 300
      evaluation_periods  = 3
      datapoints_to_alarm = 3
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = "backend-database"
    }
  }

  web_wallet_alarms = var.enable_web_wallet ? {
    web-wallet-proxy-throttled = {
      description         = "The web-wallet same-origin proxy was throttled twice."
      namespace           = "AWS/Lambda"
      metric_name         = "Throttles"
      dimensions          = { FunctionName = module.web_wallet[0].proxy_function_name }
      statistic           = "Sum"
      comparison_operator = "GreaterThanThreshold"
      threshold           = 0
      period              = 60
      evaluation_periods  = 2
      datapoints_to_alarm = 2
      treat_missing_data  = "notBreaching"
      severity            = "critical"
      service             = "web-wallet"
    }
    web-wallet-proxy-errors = {
      description         = "The web-wallet same-origin proxy failed at least three requests."
      namespace           = "AWS/Lambda"
      metric_name         = "Errors"
      dimensions          = { FunctionName = module.web_wallet[0].proxy_function_name }
      statistic           = "Sum"
      comparison_operator = "GreaterThanOrEqualToThreshold"
      threshold           = 3
      period              = 300
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = "web-wallet"
    }
  } : {}

  api_edge_distributions = merge(
    { account-service = module.account_service_cloudfront.distribution_id },
    var.enable_zkmoney_api ? { zkmoney-api = module.zkmoney_api_cloudfront[0].distribution_id } : {},
  )

  edge_distributions = merge(
    local.api_edge_distributions,
    var.enable_web_wallet ? { web-wallet = module.web_wallet[0].distribution_id } : {},
  )

  edge_alarms = { for key, distribution_id in local.edge_distributions : "${key}-cloudfront-5xx-rate" => {
    description         = "${key} CloudFront 5xx rate exceeded two percent with at least twenty requests."
    comparison_operator = "GreaterThanThreshold"
    threshold           = 2
    period              = 300
    evaluation_periods  = 1
    datapoints_to_alarm = 1
    treat_missing_data  = "notBreaching"
    severity            = "warning"
    service             = key
    metric_queries = [
      {
        id          = "requests"
        return_data = false
        metric = {
          namespace   = "AWS/CloudFront"
          metric_name = "Requests"
          dimensions  = { DistributionId = distribution_id, Region = "Global" }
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
          dimensions  = { DistributionId = distribution_id, Region = "Global" }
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
  } }

  posthog_alarms = var.enable_zkmoney_api ? {
    posthog-forward-dropped = {
      description         = "The zkmoney-api PostHog forwarding queue dropped an event."
      namespace           = "Obsidion/${local.environment_prefix}${var.deployment == null ? "" : "/${var.deployment}"}"
      metric_name         = "PosthogForwardDropped"
      dimensions          = {}
      statistic           = "Sum"
      comparison_operator = "GreaterThanThreshold"
      threshold           = 0
      period              = 300
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = "zkmoney-api"
    }
  } : {}

  scheduler_alarms = var.enable_oidc_jwk_cron ? {
    oidc-jwk-invocation-dropped = {
      description         = "EventBridge Scheduler abandoned an OIDC JWK cron invocation."
      namespace           = "AWS/Scheduler"
      metric_name         = "InvocationDroppedCount"
      dimensions          = { ScheduleGroup = "default" }
      statistic           = "Sum"
      comparison_operator = "GreaterThanThreshold"
      threshold           = 0
      period              = 300
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      treat_missing_data  = "notBreaching"
      severity            = "critical"
      service             = "oidc-jwk-cron"
    }
    oidc-jwk-target-errors = {
      description         = "EventBridge Scheduler could not invoke the OIDC JWK cron target."
      namespace           = "AWS/Scheduler"
      metric_name         = "TargetErrorCount"
      dimensions          = { ScheduleGroup = "default" }
      statistic           = "Sum"
      comparison_operator = "GreaterThanThreshold"
      threshold           = 0
      period              = 300
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = "oidc-jwk-cron"
    }
  } : {}

  oidc_cron_alarms = var.enable_oidc_jwk_cron ? {
    oidc-jwk-cron-errors = {
      description         = "The OIDC JWK cron logged an error."
      namespace           = "Obsidion/${local.environment_prefix}${var.deployment == null ? "" : "/${var.deployment}"}"
      metric_name         = "OidcJwkCronErrors"
      dimensions          = {}
      statistic           = "Sum"
      comparison_operator = "GreaterThanThreshold"
      threshold           = 0
      period              = 300
      evaluation_periods  = 1
      datapoints_to_alarm = 1
      treat_missing_data  = "notBreaching"
      severity            = "warning"
      service             = "oidc-jwk-cron"
    }
    # Hour-aligned buckets: three of them absorb the current partial hour and one failed run, so this
    # pages on the second consecutive miss, whatever stopped the sync (not scheduled, crashed, or hung).
    oidc-jwk-sync-stale = {
      description         = "No OIDC JWK sync succeeded in the last two hours; the on-chain key set is going stale."
      namespace           = "Obsidion/${local.environment_prefix}${var.deployment == null ? "" : "/${var.deployment}"}"
      metric_name         = "OidcJwkSyncSucceeded"
      dimensions          = {}
      statistic           = "Sum"
      comparison_operator = "LessThanThreshold"
      threshold           = 1
      period              = 3600
      evaluation_periods  = 3
      datapoints_to_alarm = 3
      treat_missing_data  = "breaching"
      severity            = "critical"
      service             = "oidc-jwk-cron"
    }
  } : {}

  backend_alarms = merge(
    local.ecs_service_alarms,
    local.alb_alarms,
    local.database_alarms,
    local.web_wallet_alarms,
    local.posthog_alarms,
    local.scheduler_alarms,
    local.oidc_cron_alarms,
  )

  backend_edge_metrics = concat([for key, distribution_id in local.api_edge_distributions : [
    ["AWS/CloudFront", "Requests", "DistributionId", distribution_id, "Region", "Global", { label = "${key} requests", stat = "Sum" }],
    ["AWS/CloudFront", "5xxErrorRate", "DistributionId", distribution_id, "Region", "Global", { label = "${key} 5xx rate", stat = "Average", yAxis = "right" }],
  ]]...)

  backend_request_metrics = concat([for key, service in local.observable_ecs_services : [
    ["AWS/ApplicationELB", "RequestCount", "LoadBalancer", local.core.alb_arn_suffix, "TargetGroup", service.target_group_arn_suffix, { label = "${key} requests", stat = "Sum" }],
    ["AWS/ApplicationELB", "HTTPCode_Target_4XX_Count", "LoadBalancer", local.core.alb_arn_suffix, "TargetGroup", service.target_group_arn_suffix, { label = "${key} 4xx", stat = "Sum" }],
    ["AWS/ApplicationELB", "HTTPCode_Target_5XX_Count", "LoadBalancer", local.core.alb_arn_suffix, "TargetGroup", service.target_group_arn_suffix, { label = "${key} 5xx", stat = "Sum" }],
  ]]...)

  backend_latency_metrics = concat([for key, service in local.observable_ecs_services : [
    ["AWS/ApplicationELB", "TargetResponseTime", "LoadBalancer", local.core.alb_arn_suffix, "TargetGroup", service.target_group_arn_suffix, { label = "${key} p95", stat = "p95" }],
  ]]...)

  backend_availability_metrics = concat([for key, service in local.observable_ecs_services : [
    ["AWS/ApplicationELB", "HealthyHostCount", "LoadBalancer", local.core.alb_arn_suffix, "TargetGroup", service.target_group_arn_suffix, { label = "${key} healthy targets", stat = "Minimum" }],
    ["ECS/ContainerInsights", "RunningTaskCount", "ClusterName", local.core.ecs_cluster_name, "ServiceName", service.service_name, { label = "${key} running tasks", stat = "Minimum" }],
  ]]...)

  backend_compute_metrics = concat([for key, service in local.observable_ecs_services : [
    ["AWS/ECS", "CPUUtilization", "ClusterName", local.core.ecs_cluster_name, "ServiceName", service.service_name, { label = "${key} CPU", stat = "Average" }],
    ["AWS/ECS", "MemoryUtilization", "ClusterName", local.core.ecs_cluster_name, "ServiceName", service.service_name, { label = "${key} memory", stat = "Average" }],
  ]]...)

  backend_dashboard_widgets = concat([
    {
      type = "metric", width = 12, height = 7,
      properties = {
        title   = "Backend requests and responses", region = var.aws_region, period = 300, view = "timeSeries", stacked = false,
        metrics = local.backend_request_metrics
      }
    },
    {
      type = "metric", width = 12, height = 7,
      properties = {
        title   = "Backend target latency", region = var.aws_region, period = 300, view = "timeSeries", stacked = false,
        metrics = local.backend_latency_metrics
      }
    },
    {
      type = "metric", width = 12, height = 7,
      properties = {
        title   = "Backend availability", region = var.aws_region, period = 60, view = "timeSeries", stacked = false,
        metrics = local.backend_availability_metrics
      }
    },
    {
      type = "metric", width = 12, height = 7,
      properties = {
        title   = "ECS saturation", region = var.aws_region, period = 300, view = "timeSeries", stacked = false,
        yAxis   = { left = { min = 0, max = 100 } },
        metrics = local.backend_compute_metrics
      }
    },
    {
      type = "metric", width = 12, height = 7,
      properties = {
        title = "Database capacity", region = var.aws_region, period = 300, view = "timeSeries", stacked = false,
        metrics = [
          ["AWS/RDS", "FreeStorageSpace", "DBInstanceIdentifier", local.core.rds_identifier, { label = "Free storage", stat = "Minimum" }],
          ["AWS/RDS", "FreeableMemory", "DBInstanceIdentifier", local.core.rds_identifier, { label = "Freeable memory", stat = "Minimum" }],
        ]
      }
    },
    {
      type = "metric", width = 12, height = 7,
      properties = {
        title = "Database load", region = var.aws_region, period = 300, view = "timeSeries", stacked = false,
        metrics = [
          ["AWS/RDS", "CPUUtilization", "DBInstanceIdentifier", local.core.rds_identifier, { label = "CPU", stat = "Average" }],
          ["AWS/RDS", "DatabaseConnections", "DBInstanceIdentifier", local.core.rds_identifier, { label = "Connections", stat = "Average", yAxis = "right" }],
        ]
      }
    },
    ], [for widget in [
      {
        type = "metric", width = 24, height = 7,
        properties = {
          title = "Backend WAF", region = "us-east-1", period = 300, view = "timeSeries", stacked = false,
          metrics = [
            ["AWS/WAFV2", "AllowedRequests", "WebACL", one(module.waf_cloudfront[*].web_acl_name), "Rule", "ALL", { label = "Allowed", stat = "Sum" }],
            ["AWS/WAFV2", "BlockedRequests", "WebACL", one(module.waf_cloudfront[*].web_acl_name), "Rule", "ALL", { label = "Blocked", stat = "Sum" }],
            ["AWS/WAFV2", "CountedRequests", "WebACL", one(module.waf_cloudfront[*].web_acl_name), "Rule", "ALL", { label = "Counted", stat = "Sum" }],
          ]
        }
      },
    ] : widget if var.waf_enabled], [
    {
      type = "metric", width = 24, height = 7,
      properties = {
        title   = "Backend API edge", region = "us-east-1", period = 300, view = "timeSeries", stacked = false,
        metrics = local.backend_edge_metrics
      }
    },
    ], [for widget in [
      {
        type = "metric", width = 24, height = 7,
        properties = {
          title = "Analytics delivery", region = var.aws_region, period = 300, view = "timeSeries", stacked = false,
          metrics = [
            ["Obsidion/${local.environment_prefix}${var.deployment == null ? "" : "/${var.deployment}"}", "PosthogForwardDropped", { label = "PostHog drops", stat = "Sum" }],
          ]
        }
      },
      ] : widget if var.enable_zkmoney_api], [for widget in [
      {
        type = "metric", width = 12, height = 7,
        properties = {
          title = "Web-wallet proxy", region = var.aws_region, period = 300, view = "timeSeries", stacked = false,
          metrics = [
            ["AWS/Lambda", "Invocations", "FunctionName", one(module.web_wallet[*].proxy_function_name), { label = "Invocations", stat = "Sum" }],
            ["AWS/Lambda", "Errors", "FunctionName", one(module.web_wallet[*].proxy_function_name), { label = "Errors", stat = "Sum" }],
            ["AWS/Lambda", "Throttles", "FunctionName", one(module.web_wallet[*].proxy_function_name), { label = "Throttles", stat = "Sum" }],
            ["AWS/Lambda", "Duration", "FunctionName", one(module.web_wallet[*].proxy_function_name), { label = "Duration p95", stat = "p95", yAxis = "right" }],
          ]
        }
      },
      {
        type = "metric", width = 12, height = 7,
        properties = {
          title = "Web-wallet edge", region = "us-east-1", period = 300, view = "timeSeries", stacked = false,
          metrics = [
            ["AWS/CloudFront", "Requests", "DistributionId", one(module.web_wallet[*].distribution_id), "Region", "Global", { label = "Requests", stat = "Sum" }],
            ["AWS/CloudFront", "4xxErrorRate", "DistributionId", one(module.web_wallet[*].distribution_id), "Region", "Global", { label = "4xx rate", stat = "Average", yAxis = "right" }],
            ["AWS/CloudFront", "5xxErrorRate", "DistributionId", one(module.web_wallet[*].distribution_id), "Region", "Global", { label = "5xx rate", stat = "Average", yAxis = "right" }],
          ]
        }
      },
      ] : widget if var.enable_web_wallet], [for widget in [
      {
        type = "metric", width = 24, height = 7,
        properties = {
          title = "Web-wallet WAF", region = "us-east-1", period = 300, view = "timeSeries", stacked = false,
          metrics = [
            ["AWS/WAFV2", "AllowedRequests", "WebACL", one(module.waf_web_wallet[*].web_acl_name), "Rule", "ALL", { label = "Allowed", stat = "Sum" }],
            ["AWS/WAFV2", "BlockedRequests", "WebACL", one(module.waf_web_wallet[*].web_acl_name), "Rule", "ALL", { label = "Blocked", stat = "Sum" }],
            ["AWS/WAFV2", "CountedRequests", "WebACL", one(module.waf_web_wallet[*].web_acl_name), "Rule", "ALL", { label = "Counted", stat = "Sum" }],
          ]
        }
      },
      ] : widget if var.enable_web_wallet && var.waf_enabled], [for widget in [
      {
        type = "metric", width = 24, height = 7,
        properties = {
          title = "OIDC JWK schedule", region = var.aws_region, period = 300, view = "timeSeries", stacked = false,
          metrics = [
            ["AWS/Scheduler", "InvocationAttemptCount", "ScheduleGroup", "default", { label = "Attempts", stat = "Sum" }],
            ["AWS/Scheduler", "TargetErrorCount", "ScheduleGroup", "default", { label = "Target errors", stat = "Sum" }],
            ["AWS/Scheduler", "InvocationDroppedCount", "ScheduleGroup", "default", { label = "Dropped", stat = "Sum" }],
            ["Obsidion/${local.environment_prefix}${var.deployment == null ? "" : "/${var.deployment}"}", "OidcJwkSyncSucceeded", { label = "Syncs succeeded", stat = "Sum" }],
            ["Obsidion/${local.environment_prefix}${var.deployment == null ? "" : "/${var.deployment}"}", "OidcJwkCronErrors", { label = "Cron errors", stat = "Sum" }],
          ]
        }
      },
  ] : widget if var.enable_oidc_jwk_cron])
}

module "observability" {
  count  = var.observability_enabled ? 1 : 0
  source = "../lib/observability"

  name_prefix            = local.name_prefix
  dashboard_name         = "${local.name_prefix}-operations"
  dashboard_widgets      = local.backend_dashboard_widgets
  actions_enabled        = var.observability_actions_enabled
  notification_topic_arn = var.observability_notification_topic_arn
  alarms                 = local.backend_alarms
  dashboard_alarm_arns   = try(values(module.edge_observability[0].alarm_arns), [])
  log_metric_filters = merge(
    var.enable_zkmoney_api ? {
      posthog-forward-dropped = {
        log_group_name = module.zkmoney_api[0].log_group_name
        pattern        = "{ $.event = \"posthog.forward.dropped\" }"
        namespace      = "Obsidion/${local.environment_prefix}${var.deployment == null ? "" : "/${var.deployment}"}"
        metric_name    = "PosthogForwardDropped"
        value          = "$.count"
        unit           = "Count"
      }
    } : {},
    var.enable_oidc_jwk_cron ? {
      oidc-jwk-cron-errors = {
        log_group_name = module.oidc_jwk_cron[0].log_group_name
        pattern        = "{ $.level = \"error\" }"
        namespace      = "Obsidion/${local.environment_prefix}${var.deployment == null ? "" : "/${var.deployment}"}"
        metric_name    = "OidcJwkCronErrors"
      }
      oidc-jwk-sync-succeeded = {
        log_group_name = module.oidc_jwk_cron[0].log_group_name
        pattern        = "{ $.event = \"scheduled_job.completed\" && $.outcome = \"succeeded\" }"
        namespace      = "Obsidion/${local.environment_prefix}${var.deployment == null ? "" : "/${var.deployment}"}"
        metric_name    = "OidcJwkSyncSucceeded"
      }
    } : {},
  )
  # FreeStorageSpace cannot see the autoscaling cap approaching; RDS low-storage events can.
  rds_event_subscriptions = {
    database-low-storage = {
      source_ids       = [local.core.rds_identifier]
      event_categories = ["low storage"]
    }
  }
  tags = local.observability_tags
}

# CloudFront publishes its standard metrics only in us-east-1, so the edge alarms and their SNS action
# live there. The main dashboard is global: it renders the edge widgets and lists these alarms.
module "edge_observability" {
  count  = var.observability_enabled ? 1 : 0
  source = "../lib/observability"
  providers = {
    aws = aws.us_east_1
  }

  name_prefix            = "${local.name_prefix}-edge"
  create_dashboard       = false
  actions_enabled        = var.observability_actions_enabled
  notification_topic_arn = var.edge_observability_notification_topic_arn
  alarms                 = local.edge_alarms
  tags                   = local.observability_tags
}
