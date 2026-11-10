# ohttp-gateway: the wallet's Oblivious HTTP gateway (RFC 9458), packages/backend/ohttp-gateway.
# Every request arrives from the third-party relay, so per-IP rules would count one client: the
# WAF limits the gateway as a whole. Targets are inside the ciphertext, so per-target limits live
# in the gateway's TARGETS (concurrency, ratePerMinute) and per-target alarms read its logs.

locals {
  ohttp_gateway_host = "gateway.${var.service_domain_suffix}"
  ohttp_gateway_waf  = var.enable_ohttp_gateway && var.waf_enabled
  # Each line is one request (src/log.ts); `target` is a name from TARGETS.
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
    PORT                    = "5080"
    OBSIDION_SECRETS_SOURCE = "aws"
    OBSIDION_TIER           = var.env
    AWS_REGION              = var.aws_region
  }, var.deployment == null ? {} : { OBSIDION_SECRETS_PREFIX = local.ssm_prefix })

  runtime_secret_arns = [module.secrets["ohttp-gateway"].arn_pattern, module.secrets["ohttp-gateway"].path_arn]

  listener_rule = {
    host_headers = [local.ohttp_gateway_host]
    priority     = var.listener_priority == null ? 180 : var.listener_priority + 2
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

# The relay vendor's published egress ranges. Empty adds no rule: neither vendor publishes them yet.
resource "aws_wafv2_ip_set" "ohttp_relay_egress" {
  count    = local.ohttp_gateway_waf && length(var.ohttp_gateway_relay_egress_cidrs) > 0 ? 1 : 0
  provider = aws.us_east_1

  name               = "${local.name_prefix}-ohttp-relay-egress"
  description        = "Egress of the OHTTP relay vendor. The only callers of the gateway."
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
  # Per target: 4xx and 5xx counts and latency, from the gateway's log lines. 4xx includes the
  # target's own answers (an account-service 409), so its threshold is high.
  ohttp_gateway_log_metric_filters = var.enable_ohttp_gateway ? merge(concat([for t in var.ohttp_gateway_target_names : {
    "ohttp-gateway-${t}-4xx" = {
      log_group_name = module.ohttp_gateway[0].log_group_name
      pattern        = "{ $.event = \"ohttp.request\" && $.target = \"${t}\" && $.status >= 400 && $.status < 500 }"
      namespace      = local.ohttp_gateway_metrics_namespace
      metric_name    = "${t}-4xx"
      value          = "1"
      unit           = "Count"
    }
    "ohttp-gateway-${t}-5xx" = {
      log_group_name = module.ohttp_gateway[0].log_group_name
      pattern        = "{ $.event = \"ohttp.request\" && $.target = \"${t}\" && $.status >= 500 }"
      namespace      = local.ohttp_gateway_metrics_namespace
      metric_name    = "${t}-5xx"
      value          = "1"
      unit           = "Count"
    }
    "ohttp-gateway-${t}-latency" = {
      log_group_name = module.ohttp_gateway[0].log_group_name
      pattern        = "{ $.event = \"ohttp.request\" && $.target = \"${t}\" }"
      namespace      = local.ohttp_gateway_metrics_namespace
      metric_name    = "${t}-latency"
      value          = "$.latencyMs"
      unit           = "Milliseconds"
    }
    }], [{
      # A build pinned to a key the gateway no longer holds.
      ohttp-gateway-key-rejected = {
        log_group_name = module.ohttp_gateway[0].log_group_name
        pattern        = "{ $.event = \"ohttp.request\" && $.outcome = \"keyRejected\" }"
        namespace      = local.ohttp_gateway_metrics_namespace
        metric_name    = "key-rejected"
        value          = "1"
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
    # Every alarm has the same attributes, so the conditional below has one type.
    extended_statistic = null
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
    "ohttp-gateway-${t}-p95" = merge(local.ohttp_gateway_alarm_base, {
      description         = "ohttp-gateway p95 latency for ${t} stayed over ${var.ohttp_gateway_p95_alarm_ms} ms for fifteen minutes."
      metric_name         = "${t}-latency"
      extended_statistic  = "p95"
      comparison_operator = "GreaterThanThreshold"
      threshold           = var.ohttp_gateway_p95_alarm_ms
      evaluation_periods  = 3
      datapoints_to_alarm = 3
    })
    }], [{
      ohttp-gateway-key-rejected = merge(local.ohttp_gateway_alarm_base, {
        description = "ohttp-gateway refused at least ten requests for an unknown key id within five minutes."
        metric_name = "key-rejected"
        threshold   = 10
      })
  }])...) : {}
}
