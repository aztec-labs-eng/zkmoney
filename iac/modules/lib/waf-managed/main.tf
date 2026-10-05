# Geo blocking, managed rules and IP rate limiting, with count mode, per-rule overrides and
# redacted logging.
# CLOUDFRONT callers pass `providers = { aws = aws.us_east_1 }`.
terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.30"
    }
  }
}

locals {
  geo_count         = !var.geo_enforce
  rate_count        = var.rate_limit_enforce == null ? var.count_mode : !var.rate_limit_enforce
  geo_region_labels = [for r in var.geo_blocked_regions : "awswaf:clientip:geo:region:${r}"]
  managed_groups = merge({
    AWSManagedRulesCommonRuleSet          = { priority = 10, metric = "common-rules" }
    AWSManagedRulesKnownBadInputsRuleSet  = { priority = 20, metric = "bad-inputs" }
    AWSManagedRulesAmazonIpReputationList = { priority = 30, metric = "ip-rep" }
    }, var.block_anonymous_ips ? {
    AWSManagedRulesAnonymousIpList = { priority = 40, metric = "anon-ip" }
  } : {})
  # A large_body_route needs the size rule to count; BlockOversizeBody then re-applies it everywhere else.
  managed_rule_overrides = var.large_body_route == null ? var.managed_rule_overrides : merge(var.managed_rule_overrides, {
    AWSManagedRulesCommonRuleSet = concat(lookup(var.managed_rule_overrides, "AWSManagedRulesCommonRuleSet", []), ["SizeRestrictions_BODY"])
  })
  managed_rule_names = {
    for name in keys(local.managed_groups) : name => setunion(
      lookup(local.managed_rule_overrides, name, []),
      lookup(var.managed_rule_blocks, name, []),
    )
  }
  # After RateLimitPerIp, so the forwarded-viewer proxy exemption at 99 covers these buckets too.
  route_rate_rules = [for i, name in keys(var.route_rate_limits) : merge(var.route_rate_limits[name], {
    name     = name
    priority = 101 + i
  })]
}

# Discover AWS's rule inventory. Existing consumers with default settings need no reads.
# Reject misspelled overrides: AWS silently ignores unknown managed-rule names.
data "aws_wafv2_managed_rule_group" "managed" {
  for_each    = { for name, group in local.managed_groups : name => group if var.count_mode || length(local.managed_rule_names[name]) > 0 }
  name        = each.key
  scope       = var.scope
  vendor_name = "AWS"
  lifecycle {
    postcondition {
      condition     = length(setsubtract(local.managed_rule_names[each.key], toset(self.rules[*].name))) == 0
      error_message = "A managed_rule_overrides or managed_rule_blocks entry names a rule absent from ${each.key}."
    }
  }
}

resource "aws_wafv2_web_acl" "this" {
  name        = var.name
  description = var.description == "" ? null : var.description
  scope       = var.scope
  default_action {
    allow {}
  }
  dynamic "custom_response_body" {
    for_each = length(var.geo_blocked_countries) > 0 ? [1] : []
    content {
      key          = "geo-blocked"
      content      = "This application is not available in your country or region. Please note that access from certain jurisdictions, including those subject to sanctions or other legal restrictions, is prohibited."
      content_type = "TEXT_PLAIN"
    }
  }
  # Priority 0: our own egress terminates here. A scope-down on the geo rules alone would leave
  # these callers sharing one rate-limit bucket for every viewer behind them.
  dynamic "rule" {
    for_each = var.trusted_proxy_ip_set_arn == null ? [] : [1]
    content {
      name     = "AllowTrustedProxies"
      priority = 0
      action {
        allow {}
      }
      statement {
        ip_set_reference_statement {
          arn = var.trusted_proxy_ip_set_arn
        }
      }
      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = "${var.name}-trusted-proxies"
        sampled_requests_enabled   = var.sampled_requests_enabled
      }
    }
  }
  dynamic "rule" {
    for_each = length(var.geo_blocked_countries) > 0 ? [1] : []
    content {
      name     = "GeoBlockCountry"
      priority = 1
      action {
        dynamic "count" {
          for_each = local.geo_count ? [1] : []
          content {}
        }
        dynamic "block" {
          for_each = local.geo_count ? [] : [1]
          content {
            custom_response {
              response_code            = 403
              custom_response_body_key = "geo-blocked"
            }
          }
        }
      }
      statement {
        geo_match_statement {
          country_codes = var.geo_blocked_countries
        }
      }
      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = "${var.name}-geo-country"
        sampled_requests_enabled   = var.sampled_requests_enabled
      }
    }
  }
  # Geo labels land after the country rule finishes, so region matching needs its own rule.
  dynamic "rule" {
    for_each = length(var.geo_blocked_regions) > 0 ? [1] : []
    content {
      name     = "GeoBlockRegion"
      priority = 2
      action {
        dynamic "count" {
          for_each = local.geo_count ? [1] : []
          content {}
        }
        dynamic "block" {
          for_each = local.geo_count ? [] : [1]
          content {
            custom_response {
              response_code            = 403
              custom_response_body_key = "geo-blocked"
            }
          }
        }
      }
      statement {
        dynamic "label_match_statement" {
          for_each = length(local.geo_region_labels) == 1 ? local.geo_region_labels : []
          content {
            scope = "LABEL"
            key   = label_match_statement.value
          }
        }
        dynamic "or_statement" {
          for_each = length(local.geo_region_labels) > 1 ? [1] : []
          content {
            dynamic "statement" {
              for_each = local.geo_region_labels
              content {
                label_match_statement {
                  scope = "LABEL"
                  key   = statement.value
                }
              }
            }
          }
        }
      }
      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = "${var.name}-geo-region"
        sampled_requests_enabled   = var.sampled_requests_enabled
      }
    }
  }
  dynamic "rule" {
    for_each = local.managed_groups
    content {
      name     = rule.key
      priority = rule.value.priority
      # Individual rules count too, so later matches remain visible. The group override also
      # prevents an AWS rule added between plan and apply from blocking during observation.
      override_action {
        dynamic "count" {
          for_each = var.count_mode ? [1] : []
          content {}
        }
        dynamic "none" {
          for_each = var.count_mode ? [] : [1]
          content {}
        }
      }
      statement {
        managed_rule_group_statement {
          name        = rule.key
          vendor_name = "AWS"
          dynamic "rule_action_override" {
            for_each = var.count_mode ? toset(data.aws_wafv2_managed_rule_group.managed[rule.key].rules[*].name) : toset(lookup(local.managed_rule_overrides, rule.key, []))
            content {
              name = rule_action_override.value
              action_to_use {
                count {}
              }
            }
          }
          dynamic "rule_action_override" {
            for_each = var.count_mode ? toset([]) : toset(lookup(var.managed_rule_blocks, rule.key, []))
            content {
              name = rule_action_override.value
              action_to_use {
                block {}
              }
            }
          }
        }
      }
      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = "${var.name}-${rule.value.metric}"
        sampled_requests_enabled   = var.sampled_requests_enabled
      }
    }
  }
  # The counted size rule still labels the request, so this rule restores its block for every route but
  # large_body_route.
  dynamic "rule" {
    for_each = var.large_body_route == null ? [] : [var.large_body_route]
    content {
      name     = "BlockOversizeBody"
      priority = 11
      action {
        dynamic "count" {
          for_each = var.count_mode ? [1] : []
          content {}
        }
        dynamic "block" {
          for_each = var.count_mode ? [] : [1]
          content {}
        }
      }
      statement {
        and_statement {
          statement {
            label_match_statement {
              scope = "LABEL"
              key   = "awswaf:managed:aws:core-rule-set:SizeRestrictions_Body"
            }
          }
          statement {
            not_statement {
              statement {
                and_statement {
                  statement {
                    byte_match_statement {
                      positional_constraint = "EXACTLY"
                      search_string         = rule.value.host
                      field_to_match {
                        single_header { name = "host" }
                      }
                      text_transformation {
                        priority = 0
                        type     = "LOWERCASE"
                      }
                    }
                  }
                  statement {
                    byte_match_statement {
                      positional_constraint = "EXACTLY"
                      search_string         = rule.value.method
                      field_to_match {
                        method {}
                      }
                      text_transformation {
                        priority = 0
                        type     = "NONE"
                      }
                    }
                  }
                  statement {
                    regex_match_statement {
                      regex_string = rule.value.uri_regex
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
            }
          }
        }
      }
      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = "${var.name}-oversize-body"
        sampled_requests_enabled   = var.sampled_requests_enabled
      }
    }
  }
  # A server-side proxy is one source address to WAF, but it carries an authenticated viewer
  # address for the application. Scope forwarded-IP trust to that source set: public callers can
  # forge the header without changing their generic source-IP bucket. MATCH groups malformed values
  # into one defensive bucket; the following rule handles the missing-header case AWS skips.
  dynamic "rule" {
    for_each = var.forwarded_ip_proxy == null ? [] : [var.forwarded_ip_proxy]
    content {
      name     = "RateLimitForwardedViewerIp"
      priority = 90
      action {
        dynamic "count" {
          for_each = local.rate_count ? [1] : []
          content {}
        }
        dynamic "block" {
          for_each = local.rate_count ? [] : [1]
          content {}
        }
      }
      statement {
        rate_based_statement {
          limit                 = var.rate_limit_per_5min
          aggregate_key_type    = "FORWARDED_IP"
          evaluation_window_sec = 300
          forwarded_ip_config {
            fallback_behavior = "MATCH"
            header_name       = rule.value.header_name
          }
          scope_down_statement {
            and_statement {
              statement {
                ip_set_reference_statement {
                  arn = rule.value.source_ip_set_arn
                }
              }
              statement {
                byte_match_statement {
                  positional_constraint = "EXACTLY"
                  search_string         = rule.value.host
                  field_to_match {
                    single_header { name = "host" }
                  }
                  text_transformation {
                    priority = 0
                    type     = "LOWERCASE"
                  }
                }
              }
              statement {
                regex_match_statement {
                  regex_string = rule.value.uri_regex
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
        }
      }
      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = "${var.name}-forwarded-viewer-rate-limit"
        sampled_requests_enabled   = var.sampled_requests_enabled
      }
    }
  }
  # ForwardedIPConfig does not evaluate a request at all when its header is absent. Refuse that
  # configuration failure in enforcement mode instead of allowing the proxy around both rate
  # buckets. In count mode the miss remains observable while staging traffic continues.
  dynamic "rule" {
    for_each = var.forwarded_ip_proxy == null ? [] : [var.forwarded_ip_proxy]
    content {
      name     = "RequireForwardedViewerIp"
      priority = 91
      action {
        dynamic "count" {
          for_each = local.rate_count ? [1] : []
          content {}
        }
        dynamic "block" {
          for_each = local.rate_count ? [] : [1]
          content {}
        }
      }
      statement {
        and_statement {
          statement {
            ip_set_reference_statement {
              arn = rule.value.source_ip_set_arn
            }
          }
          statement {
            byte_match_statement {
              positional_constraint = "EXACTLY"
              search_string         = rule.value.host
              field_to_match {
                single_header { name = "host" }
              }
              text_transformation {
                priority = 0
                type     = "LOWERCASE"
              }
            }
          }
          statement {
            regex_match_statement {
              regex_string = rule.value.uri_regex
              field_to_match {
                uri_path {}
              }
              text_transformation {
                priority = 0
                type     = "NONE"
              }
            }
          }
          statement {
            not_statement {
              statement {
                size_constraint_statement {
                  comparison_operator = "GT"
                  size                = 0
                  field_to_match {
                    single_header { name = rule.value.header_name }
                  }
                  text_transformation {
                    priority = 0
                    type     = "NONE"
                  }
                }
              }
            }
          }
        }
      }
      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = "${var.name}-forwarded-viewer-required"
        sampled_requests_enabled   = var.sampled_requests_enabled
      }
    }
  }
  # Terminate only after geo, managed rules, the forwarded viewer rate rule, and its identity gate
  # have run. This is the exemption from RateLimitPerIp; putting it at priority 0 would bypass all
  # of those checks.
  dynamic "rule" {
    for_each = var.forwarded_ip_proxy == null ? [] : [var.forwarded_ip_proxy]
    content {
      name     = "AllowForwardedViewerProxy"
      priority = 99
      action {
        allow {}
      }
      statement {
        and_statement {
          statement {
            ip_set_reference_statement {
              arn = rule.value.source_ip_set_arn
            }
          }
          statement {
            byte_match_statement {
              positional_constraint = "EXACTLY"
              search_string         = rule.value.host
              field_to_match {
                single_header { name = "host" }
              }
              text_transformation {
                priority = 0
                type     = "LOWERCASE"
              }
            }
          }
          statement {
            regex_match_statement {
              regex_string = rule.value.uri_regex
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
        metric_name                = "${var.name}-forwarded-viewer-proxy"
        sampled_requests_enabled   = var.sampled_requests_enabled
      }
    }
  }
  rule {
    name     = "RateLimitPerIp"
    priority = 100
    action {
      dynamic "count" {
        for_each = local.rate_count ? [1] : []
        content {}
      }
      dynamic "block" {
        for_each = local.rate_count ? [] : [1]
        content {}
      }
    }
    statement {
      rate_based_statement {
        limit                 = var.rate_limit_per_5min
        aggregate_key_type    = "IP"
        evaluation_window_sec = 300
        dynamic "scope_down_statement" {
          for_each = var.rate_limit_uri_regex != null && var.rate_limit_additional_host_path == null ? [var.rate_limit_uri_regex] : []
          content {
            regex_match_statement {
              regex_string = scope_down_statement.value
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
        dynamic "scope_down_statement" {
          for_each = var.rate_limit_additional_host_path == null ? [] : [var.rate_limit_additional_host_path]
          content {
            or_statement {
              statement {
                regex_match_statement {
                  regex_string = var.rate_limit_uri_regex
                  field_to_match {
                    uri_path {}
                  }
                  text_transformation {
                    priority = 0
                    type     = "NONE"
                  }
                }
              }
              statement {
                and_statement {
                  statement {
                    byte_match_statement {
                      positional_constraint = "EXACTLY"
                      search_string         = lower(scope_down_statement.value.host)
                      field_to_match {
                        single_header { name = "host" }
                      }
                      text_transformation {
                        priority = 0
                        type     = "LOWERCASE"
                      }
                    }
                  }
                  statement {
                    regex_match_statement {
                      regex_string = scope_down_statement.value.uri_regex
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
            }
          }
        }
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name}-rate-limit"
      sampled_requests_enabled   = var.sampled_requests_enabled
    }
  }
  dynamic "rule" {
    for_each = local.route_rate_rules
    content {
      name     = rule.value.name
      priority = rule.value.priority
      action {
        dynamic "count" {
          for_each = local.rate_count ? [1] : []
          content {}
        }
        dynamic "block" {
          for_each = local.rate_count ? [] : [1]
          content {}
        }
      }
      statement {
        rate_based_statement {
          limit                 = rule.value.limit_per_5min
          aggregate_key_type    = "IP"
          evaluation_window_sec = 300
          scope_down_statement {
            regex_match_statement {
              regex_string = rule.value.uri_regex
              field_to_match {
                uri_path {}
              }
              # The app routes on the decoded path, so an encoded spelling must share the bucket.
              text_transformation {
                priority = 0
                type     = "URL_DECODE"
              }
            }
          }
        }
      }
      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = "${var.name}-${rule.value.name}"
        sampled_requests_enabled   = var.sampled_requests_enabled
      }
    }
  }
  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "${var.name}-overall"
    sampled_requests_enabled   = var.sampled_requests_enabled
  }
  tags = var.tags
  lifecycle {
    precondition {
      condition     = length(var.geo_blocked_regions) == 0 || length(var.geo_blocked_countries) > 0
      error_message = "geo_blocked_regions requires geo_blocked_countries: WAF adds region labels only while a country statement runs."
    }
    precondition {
      condition     = var.rate_limit_additional_host_path == null || var.rate_limit_uri_regex != null
      error_message = "rate_limit_additional_host_path requires rate_limit_uri_regex for the primary paths."
    }
    precondition {
      condition     = length(setsubtract(toset(keys(local.managed_rule_overrides)), toset(keys(local.managed_groups)))) == 0
      error_message = "managed_rule_overrides must name an enabled managed group."
    }
    precondition {
      condition     = var.large_body_route == null || !contains(lookup(var.managed_rule_overrides, "AWSManagedRulesCommonRuleSet", []), "SizeRestrictions_BODY")
      error_message = "large_body_route re-blocks the SizeRestrictions_BODY override everywhere else; pass one or the other."
    }
    precondition {
      condition     = length(setsubtract(toset(keys(var.managed_rule_blocks)), toset(keys(local.managed_groups)))) == 0
      error_message = "managed_rule_blocks must name an enabled managed group."
    }
    precondition {
      condition = alltrue([for name, rules in var.managed_rule_blocks :
        length(setintersection(toset(rules), toset(lookup(local.managed_rule_overrides, name, [])))) == 0
      ])
      error_message = "A managed rule cannot be in both managed_rule_overrides and managed_rule_blocks."
    }
  }
}

# ALBs associate here; CloudFront distributions reference this ACL's ARN in web_acl_id.
resource "aws_wafv2_web_acl_association" "alb" {
  count        = var.alb_arn == null ? 0 : 1
  resource_arn = var.alb_arn
  web_acl_arn  = aws_wafv2_web_acl.this.arn
}

resource "aws_cloudwatch_log_group" "waf" {
  count             = var.log_retention_days == null ? 0 : 1
  name              = "aws-waf-logs-${var.name}"
  retention_in_days = var.log_retention_days
  tags              = var.tags
}

resource "aws_wafv2_web_acl_logging_configuration" "this" {
  count                   = var.log_retention_days == null ? 0 : 1
  resource_arn            = aws_wafv2_web_acl.this.arn
  log_destination_configs = [trimsuffix(aws_cloudwatch_log_group.waf[0].arn, ":*")]
  dynamic "redacted_fields" {
    for_each = toset(var.redacted_headers)
    content {
      single_header {
        name = redacted_fields.value
      }
    }
  }
  # OAuth codes and other URL credentials should not enter diagnostic storage either.
  redacted_fields {
    query_string {}
  }
}
