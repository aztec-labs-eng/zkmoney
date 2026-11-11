# The wallet's OHTTP gateway (packages/backend/ohttp-gateway). Every request comes from the relay,
# so the WAF limits the gateway as a whole; per-target limits live in the gateway's TARGETS.

locals {
  ohttp_gateway_host = "gateway.${var.service_domain_suffix}"
  ohttp_gateway_waf  = var.enable_ohttp_gateway && var.waf_enabled
  # The gateway's per-target minute lines (src/log.ts).
  ohttp_gateway_metrics_namespace = "Obsidion/${local.environment_prefix}${var.deployment == null ? "" : "/${var.deployment}"}/OhttpGateway"
}

module "ohttp_gateway" {
  count  = var.enable_ohttp_gateway ? 1 : 0
  source = "../lib/ecs-service"

  name        = "ohttp-gateway"
  name_prefix = local.name_prefix

  image = "${local.ecr_url}:ohttp-gateway-${var.ohttp_gateway_image_tag}"

  # A brand-new task-def family must use false on its first apply; see zkmoney-api.
  track_deployed_image = var.ohttp_gateway_track_deployed_image
  container_port       = 5080

  cpu           = var.ohttp_gateway_cpu
  memory        = var.ohttp_gateway_memory
  desired_count = var.ohttp_gateway_autoscale.min
  autoscale     = var.ohttp_gateway_autoscale
  # The wallet has no direct path to any target, so a reclaimed task is an outage.
  is_critical = true

  env = merge({
    PORT = "5080"
    # Half the task: the rest is the runtime, the heap and the ALB's keep-alive sockets.
    MEMORY_BUDGET_BYTES     = tostring(floor(var.ohttp_gateway_memory * 1048576 / 2))
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = var.env
    AWS_REGION              = var.aws_region
  }, var.deployment == null ? {} : { OBSIDION_SECRETS_PREFIX = local.ssm_prefix })

  runtime_secret_arns = [module.secrets["ohttp-gateway"].arn_pattern, module.secrets["ohttp-gateway"].path_arn]

  listener_rule = {
    host_headers = [local.ohttp_gateway_host]
    # Tiers only (enable_ohttp_gateway refuses a deployment): a deployment's stride is two.
    priority = 180
  }

  vpc_id                      = local.core.vpc_id
  subnet_ids                  = local.core.private_subnet_ids
  ecs_cluster_arn             = local.core.ecs_cluster_arn
  ecs_task_execution_role_arn = local.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = local.core.ecs_tasks_security_group_id
  alb_https_listener_arn      = local.core.alb_https_listener_arn
  origin_verify_secret        = local.origin_verify_secret
}

module "ohttp_gateway_cloudfront" {
  count  = var.enable_ohttp_gateway ? 1 : 0
  source = "../lib/cloudfront-origin"

  name               = "${local.name_prefix}-ohttp-gateway"
  comment            = "ohttp-gateway edge (TTL=0)"
  origin_domain_name = local.core.alb_dns_name

  aliases             = [local.ohttp_gateway_host]
  acm_certificate_arn = aws_acm_certificate_validation.edge.certificate_arn
  web_acl_arn         = one(aws_wafv2_web_acl.ohttp_gateway[*].arn)
  # Relays egress worldwide.
  price_class = "PriceClass_All"
  # Must stay above the gateway's MAX_TARGET_TIMEOUT_MS.
  origin_read_timeout = 60

  # The relay forwards only these; the gateway reads nothing else.
  forward_headers      = ["Host", "Content-Type"]
  forward_query_string = false

  origin_custom_headers = local.origin_verify_headers

  cache_ttl       = { min = 0, default = 0, max = 0 }
  allowed_methods = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]
  cached_methods  = ["GET", "HEAD"]
}

resource "aws_route53_record" "ohttp_gateway" {
  count = var.publish_dns && var.enable_ohttp_gateway ? 1 : 0

  zone_id = data.aws_route53_zone.service.zone_id
  name    = local.ohttp_gateway_host
  type    = "A"

  alias {
    name                   = module.ohttp_gateway_cloudfront[0].distribution_domain
    zone_id                = module.ohttp_gateway_cloudfront[0].hosted_zone_id
    evaluate_target_health = false
  }
}

# The relay vendor's published egress ranges; empty adds no rule.
resource "aws_wafv2_ip_set" "ohttp_relay_egress" {
  count    = local.ohttp_gateway_waf && length(var.ohttp_gateway_relay_egress_cidrs) > 0 ? 1 : 0
  provider = aws.us_east_1

  name               = "${local.name_prefix}-ohttp-relay-egress"
  description        = "Egress of the OHTTP relays (vendor ranges plus the stand-in). The only callers of the gateway."
  scope              = "CLOUDFRONT"
  ip_address_version = "IPV4"
  addresses          = var.ohttp_gateway_relay_egress_cidrs
}

# No managed groups: the bodies are ciphertext, and the CommonRuleSet's 8 KiB body ceiling would
# refuse every proof.
resource "aws_wafv2_web_acl" "ohttp_gateway" {
  count    = local.ohttp_gateway_waf ? 1 : 0
  provider = aws.us_east_1

  name  = "${local.name_prefix}-ohttp-gateway"
  scope = "CLOUDFRONT"
  default_action {
    allow {}
  }

  dynamic "rule" {
    for_each = aws_wafv2_ip_set.ohttp_relay_egress
    content {
      name     = "RelayEgressOnly"
      priority = 0
      action {
        block {}
      }
      statement {
        not_statement {
          statement {
            ip_set_reference_statement {
              arn = rule.value.arn
            }
          }
        }
      }
      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = "${local.name_prefix}-ohttp-relay-egress-only"
        sampled_requests_enabled   = false
      }
    }
  }

  rule {
    name     = "KnownRoutesOnly"
    priority = 1
    action {
      block {}
    }
    statement {
      not_statement {
        statement {
          regex_match_statement {
            regex_string = "^/(gateway|\\.well-known/ohttp-gateway|ohttp-keys|health)$"
            field_to_match {
              uri_path {}
            }
            text_transformation {
              priority = 0
              type     = "NONE"
            }
          }
        }
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${local.name_prefix}-ohttp-known-routes"
      sampled_requests_enabled   = false
    }
  }

  dynamic "rule" {
    for_each = {
      GatewayRate = { priority = 10, limit = var.ohttp_gateway_rate_limit_per_5min, regex = "^/(gateway|\\.well-known/ohttp-gateway)$" }
      KeysRate    = { priority = 11, limit = var.ohttp_gateway_keys_rate_limit_per_5min, regex = "^/ohttp-keys$" }
    }
    content {
      name     = rule.key
      priority = rule.value.priority
      action {
        dynamic "count" {
          for_each = var.ohttp_gateway_waf_count_mode ? [1] : []
          content {}
        }
        dynamic "block" {
          for_each = var.ohttp_gateway_waf_count_mode ? [] : [1]
          content {}
        }
      }
      statement {
        rate_based_statement {
          limit                 = rule.value.limit
          aggregate_key_type    = "CONSTANT"
          evaluation_window_sec = 300
          scope_down_statement {
            regex_match_statement {
              regex_string = rule.value.regex
              field_to_match {
                uri_path {}
              }
              text_transformation {
                priority = 0
                type     = "NONE"
              }
            }
          }
        }
      }
      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = "${local.name_prefix}-ohttp-${rule.key}"
        sampled_requests_enabled   = false
      }
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "${local.name_prefix}-ohttp-gateway-overall"
    sampled_requests_enabled   = false
  }
}

locals {
  # 4xx includes the target's own answers (an account-service 409), so its threshold is high.
  ohttp_gateway_log_metric_filters = var.enable_ohttp_gateway ? merge(concat([for t in var.ohttp_gateway_target_names : {
    for name, value in { "4xx" = "$.status4xx", "5xx" = "$.status5xx", "p95" = "$.latencyP95Ms" } :
    "ohttp-gateway-${t}-${name}" => {
      log_group_name = module.ohttp_gateway[0].log_group_name
      pattern        = "{ $.event = \"ohttp.minute\" && $.target = \"${t}\" }"
      namespace      = local.ohttp_gateway_metrics_namespace
      metric_name    = "${t}-${name}"
      value          = value
      unit           = name == "p95" ? "Milliseconds" : "Count"
    }
    }], [for outcome in ["keyRejected", "undecryptable"] : {
    # keyRejected: a build pinned to a key the gateway no longer holds. undecryptable: a client
    # and gateway that disagree on the codec.
    "ohttp-gateway-${outcome}" = {
      log_group_name = module.ohttp_gateway[0].log_group_name
      pattern        = "{ $.event = \"ohttp.minute\" && $.${outcome} > 0 }"
      namespace      = local.ohttp_gateway_metrics_namespace
      metric_name    = outcome
      value          = "$.${outcome}"
      unit           = "Count"
    }
  }])...) : {}

  ohttp_gateway_alarm_base = {
    namespace           = local.ohttp_gateway_metrics_namespace
    comparison_operator = "GreaterThanOrEqualToThreshold"
    period              = 300
    evaluation_periods  = 1
    datapoints_to_alarm = 1
    treat_missing_data  = "notBreaching"
    severity            = "warning"
    service             = "ohttp-gateway"
    statistic           = "Sum"
  }

  ohttp_gateway_alarms = var.enable_ohttp_gateway ? merge(concat([for t in var.ohttp_gateway_target_names : {
    "ohttp-gateway-${t}-4xx" = merge(local.ohttp_gateway_alarm_base, {
      description = "ohttp-gateway answered at least ${var.ohttp_gateway_4xx_alarm_per_5min} 4xx for ${t} within five minutes."
      metric_name = "${t}-4xx"
      threshold   = var.ohttp_gateway_4xx_alarm_per_5min
    })
    "ohttp-gateway-${t}-5xx" = merge(local.ohttp_gateway_alarm_base, {
      description = "ohttp-gateway answered at least five 5xx for ${t} within five minutes."
      metric_name = "${t}-5xx"
      threshold   = 5
    })
    # The mean of each minute's p95, a histogram bucket bound.
    "ohttp-gateway-${t}-p95" = merge(local.ohttp_gateway_alarm_base, {
      description         = "ohttp-gateway p95 latency for ${t} averaged over ${var.ohttp_gateway_p95_alarm_ms} ms for fifteen minutes."
      metric_name         = "${t}-p95"
      statistic           = "Average"
      comparison_operator = "GreaterThanThreshold"
      threshold           = var.ohttp_gateway_p95_alarm_ms
      evaluation_periods  = 3
      datapoints_to_alarm = 3
    })
    }], [{
    ohttp-gateway-keyRejected = merge(local.ohttp_gateway_alarm_base, {
      description = "ohttp-gateway refused at least ten requests for an unknown key id within five minutes."
      metric_name = "keyRejected"
      threshold   = 10
    })
    ohttp-gateway-undecryptable = merge(local.ohttp_gateway_alarm_base, {
      description = "ohttp-gateway could not open at least fifty requests within five minutes."
      metric_name = "undecryptable"
      threshold   = 50
    })
  }])...) : {}
}

# ohttp-canary: canary.ts from the gateway's image, a one-shot task on a schedule. It reads the
# tier's live profile and sends node, L1 and account-service reads through the relay its wallets
# use, so it covers the relay and the targets too. It takes the gateway's image at each apply.
locals {
  ohttp_canary = var.enable_ohttp_gateway && var.enable_ohttp_canary
}

module "ohttp_canary" {
  count  = local.ohttp_canary ? 1 : 0
  source = "../lib/eventbridge-cron-task"

  name        = "ohttp-canary"
  name_prefix = local.name_prefix
  image       = module.ohttp_gateway[0].image

  env = merge({
    ENTRY                      = "canary.ts"
    OBSIDION_TIER              = var.env
    CANARY_PROFILE_URL         = local.config_profile_url
    CANARY_EXPECTED_PROFILE_ID = var.config_expected_profile_id
    CANARY_NETWORK             = var.l2_network
    },
    var.ohttp_canary_relay == null ? {} : { CANARY_RELAY = var.ohttp_canary_relay },
  )

  schedule_expression = "rate(5 minutes)"

  vpc_id                      = local.core.vpc_id
  subnet_ids                  = local.core.private_subnet_ids
  ecs_cluster_arn             = local.core.ecs_cluster_arn
  ecs_task_execution_role_arn = local.core.ecs_task_execution_role_arn
  ecs_tasks_security_group_id = aws_security_group.ohttp_canary[0].id
}

# Outbound HTTPS only: the canary needs the profile, the relay and the image, never the VPC.
resource "aws_security_group" "ohttp_canary" {
  count = local.ohttp_canary ? 1 : 0

  name        = "${local.name_prefix}-ohttp-canary"
  description = "ohttp-canary task"
  vpc_id      = local.core.vpc_id

  egress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = { Name = "${local.name_prefix}-ohttp-canary" }
}

resource "terraform_data" "ohttp_canary_contract" {
  count = var.enable_ohttp_canary ? 1 : 0
  input = var.enable_ohttp_canary

  lifecycle {
    precondition {
      condition     = var.enable_ohttp_gateway && var.enable_config_service
      error_message = "enable_ohttp_canary requires enable_ohttp_gateway and enable_config_service: it reads the tier's profile and checks its gateway."
    }
  }
}

locals {
  ohttp_canary_log_metric_filters = local.ohttp_canary ? {
    for name, ok in { "ohttp-canary-ok" = "TRUE", "ohttp-canary-failed" = "FALSE" } : name => {
      log_group_name                    = module.ohttp_canary[0].log_group_name
      pattern                           = "{ $.event = \"ohttp.canary\" && $.ok IS ${ok} }"
      namespace                         = local.ohttp_gateway_metrics_namespace
      metric_name                       = ok == "TRUE" ? "CanaryOk" : "CanaryFailed"
      unit                              = "Count"
    }
  } : {}

  ohttp_canary_alarms = local.ohttp_canary ? {
    # Two of the last three five-minute runs failed: the wallet's own path is down for most users.
    ohttp-canary-failed = merge(local.ohttp_gateway_alarm_base, {
      description         = "Two of the last three OHTTP canary runs failed. Its log line names the failing check."
      metric_name         = "CanaryFailed"
      threshold           = 1
      period              = 300
      evaluation_periods  = 3
      datapoints_to_alarm = 2
      severity            = "critical"
      service             = "ohttp-canary"
    })
    # No passing run in twenty minutes, failed or not running: no outage signal is left. Missing
    # data breaches so a task that never starts alarms; it also alarms once on enable.
    ohttp-canary-silent = merge(local.ohttp_gateway_alarm_base, {
      description         = "No passing OHTTP canary run within twenty minutes."
      metric_name         = "CanaryOk"
      comparison_operator = "LessThanThreshold"
      threshold           = 1
      period              = 1200
      treat_missing_data  = "breaching"
      service             = "ohttp-canary"
    })
  } : {}
}
