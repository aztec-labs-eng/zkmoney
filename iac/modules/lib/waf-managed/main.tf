# Managed rules + IP rate limiting, with count mode, per-rule overrides and redacted logging.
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
  managed_groups = merge({
    AWSManagedRulesCommonRuleSet          = { priority = 10, metric = "common-rules" }
    AWSManagedRulesKnownBadInputsRuleSet  = { priority = 20, metric = "bad-inputs" }
    AWSManagedRulesAmazonIpReputationList = { priority = 30, metric = "ip-rep" }
    }, var.block_anonymous_ips ? {
    AWSManagedRulesAnonymousIpList = { priority = 40, metric = "anon-ip" }
  } : {})
}

# Discover AWS's rule inventory. Existing consumers with default settings need no reads.
# Reject misspelled overrides: AWS silently ignores unknown managed-rule names.
data "aws_wafv2_managed_rule_group" "managed" {
  for_each    = { for name, group in local.managed_groups : name => group if var.count_mode || length(lookup(var.managed_rule_overrides, name, [])) > 0 }
  name        = each.key
  scope       = var.scope
  vendor_name = "AWS"
  lifecycle {
    postcondition {
      condition     = length(setsubtract(toset(lookup(var.managed_rule_overrides, each.key, [])), toset(self.rules[*].name))) == 0
      error_message = "A managed_rule_overrides entry names a rule absent from ${each.key}."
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
            for_each = var.count_mode ? toset(data.aws_wafv2_managed_rule_group.managed[rule.key].rules[*].name) : toset(lookup(var.managed_rule_overrides, rule.key, []))
            content {
              name = rule_action_override.value
              action_to_use {
                count {}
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
  rule {
    name     = "RateLimitPerIp"
    priority = 100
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
  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "${var.name}-overall"
    sampled_requests_enabled   = var.sampled_requests_enabled
  }
  tags = var.tags
  lifecycle {
    precondition {
      condition     = var.rate_limit_additional_host_path == null || var.rate_limit_uri_regex != null
      error_message = "rate_limit_additional_host_path requires rate_limit_uri_regex for the primary paths."
    }
    precondition {
      condition     = length(setsubtract(toset(keys(var.managed_rule_overrides)), toset(keys(local.managed_groups)))) == 0
      error_message = "managed_rule_overrides must name an enabled managed group."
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
    for_each = toset(["authorization", "cookie", "x-campaign-origin-verify"])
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
