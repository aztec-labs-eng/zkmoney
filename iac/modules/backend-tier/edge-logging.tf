# Edge logging destinations + CloudFront access logs (audit worklist E1–E4). ALB access logs land
# in-region; the WAF and CloudFront log buckets live in us-east-1 because the CLOUDFRONT-scoped
# ACL and standard-logging-v2 delivery resources are us-east-1 constructs.

data "aws_caller_identity" "this" {}

locals {
  account_id = data.aws_caller_identity.this.account_id

  alb_logs_bucket_name = "${local.name_prefix}-alb-logs"
  # WAF refuses any destination whose name does not start with aws-waf-logs- (hard AWS constraint).
  waf_logs_bucket_name = "aws-waf-logs-${local.name_prefix}"
  cf_logs_bucket_name  = "${local.name_prefix}-cf-logs"

  # Regions launched before Aug 2022 (eu-west-2 included) deliver ALB logs from a per-region ELB
  # account, NOT the logdelivery.elasticloadbalancing.amazonaws.com principal. Keyed so a region
  # move fails loudly here instead of silently writing a policy delivery ignores.
  elb_log_accounts = { eu-west-2 = "652711504416" }
  elb_log_account  = local.elb_log_accounts[var.aws_region]
}

# ─── ALB access logs (in-region) ─────────────────────────────────────────────

data "aws_iam_policy_document" "alb_logs" {
  statement {
    sid = "AlbLogDeliveryWrite"

    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${local.elb_log_account}:root"]
    }

    actions = ["s3:PutObject"]
    # core/alb.tf sets the log prefix to name_prefix; the account id pins the path shape.
    resources = ["arn:aws:s3:::${local.alb_logs_bucket_name}/${local.name_prefix}/AWSLogs/${local.account_id}/*"]
  }
}

module "alb_logs_bucket" {
  source = "../lib/log-bucket"

  name        = local.alb_logs_bucket_name
  policy_json = data.aws_iam_policy_document.alb_logs.json
}

# ─── WAF + CloudFront log buckets (us-east-1) ────────────────────────────────
# Both are written by the CloudWatch vended-log delivery service. The CloudFront bucket's PutObject
# is bucket-wide because v2 suffix paths write outside AWSLogs/; the source conditions still pin
# the writer to this account's us-east-1 deliveries.

data "aws_iam_policy_document" "vended_logs" {
  for_each = {
    waf = { bucket = local.waf_logs_bucket_name, objects = "arn:aws:s3:::${local.waf_logs_bucket_name}/AWSLogs/${local.account_id}/*" }
    cf  = { bucket = local.cf_logs_bucket_name, objects = "arn:aws:s3:::${local.cf_logs_bucket_name}/*" }
  }

  statement {
    sid = "AWSLogDeliveryWrite"

    principals {
      type        = "Service"
      identifiers = ["delivery.logs.amazonaws.com"]
    }

    actions   = ["s3:PutObject"]
    resources = [each.value.objects]

    condition {
      test     = "StringEquals"
      variable = "s3:x-amz-acl"
      values   = ["bucket-owner-full-control"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account_id]
    }
    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values   = ["arn:aws:logs:us-east-1:${local.account_id}:*"]
    }
  }

  statement {
    sid = "AWSLogDeliveryAclCheck"

    principals {
      type        = "Service"
      identifiers = ["delivery.logs.amazonaws.com"]
    }

    actions   = ["s3:GetBucketAcl"]
    resources = ["arn:aws:s3:::${each.value.bucket}"]

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account_id]
    }
    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values   = ["arn:aws:logs:us-east-1:${local.account_id}:*"]
    }
  }
}

module "waf_logs_bucket" {
  source = "../lib/log-bucket"
  providers = {
    aws = aws.us_east_1
  }

  name        = local.waf_logs_bucket_name
  policy_json = data.aws_iam_policy_document.vended_logs["waf"].json
}

module "cf_logs_bucket" {
  source = "../lib/log-bucket"
  providers = {
    aws = aws.us_east_1
  }

  name        = local.cf_logs_bucket_name
  policy_json = data.aws_iam_policy_document.vended_logs["cf"].json
}

# ─── CloudFront access logs: standard logging v2, all distributions ─────────
# v2 over the legacy logging_config block: no ACL requirement on the bucket (legacy needs
# BucketOwnerPreferred), and one uniform mechanism for the lib-module and inline distributions.

locals {
  edge_log_distributions = merge(
    { account-service = module.account_service_cloudfront.distribution_arn },
    { address-registry = module.address_registry.distribution_arn },
    var.enable_zkmoney_api ? { zkmoney-api = module.zkmoney_api_cloudfront[0].distribution_arn } : {},
    var.enable_config_service ? { config-service = module.config_service[0].distribution_arn } : {},
    var.enable_web_wallet ? { web-wallet = module.web_wallet[0].distribution_arn } : {},
    var.enable_web_wallet && var.enable_web_wallet_previews ? { web-wallet-previews = module.web_wallet[0].preview_distribution_arn } : {},
  )
}

resource "aws_cloudwatch_log_delivery_destination" "cf_access_logs" {
  provider = aws.us_east_1

  name          = "${local.name_prefix}-cf-access-logs"
  output_format = "json"

  delivery_destination_configuration {
    destination_resource_arn = module.cf_logs_bucket.bucket_arn
  }
}

resource "aws_cloudwatch_log_delivery_source" "cf_access_logs" {
  for_each = local.edge_log_distributions
  provider = aws.us_east_1

  name         = "${local.name_prefix}-${each.key}-cf"
  log_type     = "ACCESS_LOGS"
  resource_arn = each.value
}

resource "aws_cloudwatch_log_delivery" "cf_access_logs" {
  for_each = local.edge_log_distributions
  provider = aws.us_east_1

  delivery_source_name     = aws_cloudwatch_log_delivery_source.cf_access_logs[each.key].name
  delivery_destination_arn = aws_cloudwatch_log_delivery_destination.cf_access_logs.arn

  # Per-distribution prefix keeps one bucket navigable. All fields kept — filter once the real
  # shape and volume are known, not before.
  s3_delivery_configuration {
    suffix_path = "/${each.key}/{yyyy}/{MM}/{dd}"
  }
}
