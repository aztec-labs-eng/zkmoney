# WAFv2 web ACL with AWS-managed rule groups + IP-based rate limiting.
#
# Two scopes are possible per AWS:
#   - REGIONAL: attach to ALBs, API Gateway, App Runner.
#   - CLOUDFRONT: attach to CloudFront distributions only. Must be created
#     in us-east-1 regardless of the resource's region.
#
# Pass `scope = "REGIONAL"` for ALB-fronted services (fees, email-registry),
# `scope = "CLOUDFRONT"` for CloudFront-fronted services (ens-gateway).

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
      sampled_requests_enabled   = true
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
      sampled_requests_enabled   = true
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
      sampled_requests_enabled   = true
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
        sampled_requests_enabled   = true
      }
    }
  }

  # IP-based rate limit at the edge — survives multi-replica HTTP.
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
      sampled_requests_enabled   = true
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "${var.name}-overall"
    sampled_requests_enabled   = true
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
