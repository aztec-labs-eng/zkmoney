# WAFv2 web ACL with AWS-managed rule groups, optional per-route rate rules, and
# an IP-based blanket rate limit.
#
# Two scopes are possible per AWS:
#   - REGIONAL: attach to ALBs, API Gateway, App Runner.
#   - CLOUDFRONT: attach to CloudFront distributions only. Must be created
#     in us-east-1 regardless of the resource's region.
#
# Pass `scope = "REGIONAL"` for ALB-fronted services (fees, email-registry),
# `scope = "CLOUDFRONT"` for CloudFront-fronted services (account-service).

# Declared here (not in iac/envs/staging/app/providers.tf) because callers pass
# `providers = { aws = aws.us_east_1 }` to point this module at us-east-1
# for the CloudFront-scoped instance. Without a required_providers entry,
# TF can't validate that swap and emits a warning.
terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.0"
    }
  }
}

resource "aws_wafv2_web_acl" "this" {
  name        = var.name
  description = var.description
  scope       = var.scope

  default_action {
    allow {}
  }

  # AWS Managed Rules — Common Rule Set (OWASP basics, XSS, SQLi)
  rule {
    name     = "AWSManagedRulesCommonRuleSet"
    priority = 10

    override_action {
      none {}
    }

    statement {
      managed_rule_group_statement {
        name        = "AWSManagedRulesCommonRuleSet"
        vendor_name = "AWS"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name}-common-rules"
      sampled_requests_enabled   = var.sampled_requests_enabled
    }
  }

  # Known bad inputs (CVEs, common exploit patterns)
  rule {
    name     = "AWSManagedRulesKnownBadInputsRuleSet"
    priority = 20

    override_action {
      none {}
    }

    statement {
      managed_rule_group_statement {
        name        = "AWSManagedRulesKnownBadInputsRuleSet"
        vendor_name = "AWS"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name}-bad-inputs"
      sampled_requests_enabled   = var.sampled_requests_enabled
    }
  }

  # IP reputation: known malicious IPs / botnets / scanners
  rule {
    name     = "AWSManagedRulesAmazonIpReputationList"
    priority = 30

    override_action {
      none {}
    }

    statement {
      managed_rule_group_statement {
        name        = "AWSManagedRulesAmazonIpReputationList"
        vendor_name = "AWS"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name}-ip-rep"
      sampled_requests_enabled   = var.sampled_requests_enabled
    }
  }

  # Anonymous IPs (Tor, hosting providers, VPN exit nodes)
  dynamic "rule" {
    for_each = var.block_anonymous_ips ? [1] : []
    content {
      name     = "AWSManagedRulesAnonymousIpList"
      priority = 40

      override_action {
        none {}
      }

      statement {
        managed_rule_group_statement {
          name        = "AWSManagedRulesAnonymousIpList"
          vendor_name = "AWS"
        }
      }

      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = "${var.name}-anon-ip"
        sampled_requests_enabled   = var.sampled_requests_enabled
      }
    }
  }

  # Per-route per-IP rate rules. Each scopes its rate bucket to one leaf route via
  # an AND of the exact request method and an anchored path regex. Path matching
  # applies URL_DECODE then LOWERCASE, so patterns are written lowercase and
  # case/encoding variants of a route cannot slip past to the blanket rule alone.
  dynamic "rule" {
    for_each = { for r in var.scoped_rate_rules : r.name => r }
    content {
      name     = rule.value.name
      priority = rule.value.priority

      action {
        dynamic "count" {
          for_each = rule.value.action == "count" ? [1] : []
          content {}
        }
        dynamic "block" {
          for_each = rule.value.action == "block" ? [1] : []
          content {}
        }
      }

      statement {
        rate_based_statement {
          limit                 = rule.value.limit
          aggregate_key_type    = "IP"
          evaluation_window_sec = rule.value.evaluation_window_sec

          scope_down_statement {
            and_statement {
              statement {
                byte_match_statement {
                  search_string         = rule.value.method
                  positional_constraint = "EXACTLY"

                  field_to_match {
                    method {}
                  }

                  # byte_match_statement requires at least one transformation.
                  text_transformation {
                    priority = 0
                    type     = "NONE"
                  }
                }
              }

              statement {
                regex_match_statement {
                  regex_string = rule.value.path_pattern

                  field_to_match {
                    uri_path {}
                  }

                  text_transformation {
                    priority = 0
                    type     = "URL_DECODE"
                  }
                  text_transformation {
                    priority = 1
                    type     = "LOWERCASE"
                  }
                }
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

  # IP-based blanket rate limit at the edge — survives multi-replica HTTP.
  rule {
    name     = "RateLimitPerIp"
    priority = 100

    action {
      block {}
    }

    statement {
      rate_based_statement {
        limit              = var.rate_limit_per_5min
        aggregate_key_type = "IP"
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
}

# Optional ALB association — pass `alb_arn` to apply this ACL to a regional ALB.
# CloudFront associations are wired the other way: the distribution's
# `web_acl_id` field references this ACL's ARN (handled at the consumer).
resource "aws_wafv2_web_acl_association" "alb" {
  count        = var.alb_arn == null ? 0 : 1
  resource_arn = var.alb_arn
  web_acl_arn  = aws_wafv2_web_acl.this.arn
}
