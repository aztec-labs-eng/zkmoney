data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}
data "aws_region" "current" {}

locals {
  app_monitor_arn = "arn:${data.aws_partition.current.partition}:rum:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:appmonitor/${var.name}"
  bucket_stem     = replace(lower(var.name), "/[^a-z0-9-]/", "-")
  bucket_suffix   = "-rum-maps-${substr(sha256(var.name), 0, 8)}-${data.aws_caller_identity.current.account_id}-${data.aws_region.current.region}"
  bucket_name     = "${substr(local.bucket_stem, 0, min(63 - length(local.bucket_suffix), length(local.bucket_stem)))}${local.bucket_suffix}"
}

resource "aws_s3_bucket" "source_maps" {
  bucket = local.bucket_name
  tags   = var.tags
}

resource "aws_s3_bucket_public_access_block" "source_maps" {
  bucket                  = aws_s3_bucket.source_maps.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "source_maps" {
  bucket = aws_s3_bucket.source_maps.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_versioning" "source_maps" {
  bucket = aws_s3_bucket.source_maps.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "source_maps" {
  bucket = aws_s3_bucket.source_maps.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "source_maps" {
  bucket = aws_s3_bucket.source_maps.id

  depends_on = [aws_s3_bucket_versioning.source_maps]

  rule {
    id     = "expire-release-source-maps"
    status = "Enabled"
    filter {}

    expiration {
      days = var.source_map_retention_days
    }

    noncurrent_version_expiration {
      noncurrent_days = 7
    }
  }
}

data "aws_iam_policy_document" "source_maps" {
  statement {
    sid       = "RumSourceMapRead"
    actions   = ["s3:GetObject", "s3:ListBucket"]
    resources = [aws_s3_bucket.source_maps.arn, "${aws_s3_bucket.source_maps.arn}/*"]

    principals {
      type        = "Service"
      identifiers = ["rum.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }

    condition {
      test     = "ArnEquals"
      variable = "aws:SourceArn"
      values   = [local.app_monitor_arn]
    }
  }
}

resource "aws_s3_bucket_policy" "source_maps" {
  bucket = aws_s3_bucket.source_maps.id
  policy = data.aws_iam_policy_document.source_maps.json
}

resource "aws_cognito_identity_pool" "rum" {
  identity_pool_name               = replace(var.name, "-", "_")
  allow_unauthenticated_identities = true
  allow_classic_flow               = false
  tags                             = var.tags
}

data "aws_iam_policy_document" "rum_guest_assume" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = ["cognito-identity.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "cognito-identity.amazonaws.com:aud"
      values   = [aws_cognito_identity_pool.rum.id]
    }

    condition {
      test     = "ForAnyValue:StringLike"
      variable = "cognito-identity.amazonaws.com:amr"
      values   = ["unauthenticated"]
    }
  }
}

resource "aws_iam_role" "rum_guest" {
  name               = "${var.name}-rum-guest"
  assume_role_policy = data.aws_iam_policy_document.rum_guest_assume.json
  tags               = var.tags
}

data "aws_iam_policy_document" "rum_guest" {
  statement {
    actions   = ["rum:PutRumEvents"]
    resources = [local.app_monitor_arn]
  }
}

resource "aws_iam_role_policy" "rum_guest" {
  name   = "put-rum-events"
  role   = aws_iam_role.rum_guest.id
  policy = data.aws_iam_policy_document.rum_guest.json
}

resource "aws_cognito_identity_pool_roles_attachment" "rum" {
  identity_pool_id = aws_cognito_identity_pool.rum.id

  roles = {
    unauthenticated = aws_iam_role.rum_guest.arn
  }
}

# The AWS provider does not expose RUM's DeobfuscationConfiguration. CloudFormation does, so the
# monitor remains fully declarative without a local-exec AWS CLI mutation.
resource "aws_cloudformation_stack" "rum" {
  name = "${var.name}-rum-monitor"
  template_body = jsonencode({
    AWSTemplateFormatVersion = "2010-09-09"
    Resources = {
      AppMonitor = {
        Type = "AWS::RUM::AppMonitor"
        Properties = {
          Name         = var.name
          DomainList   = var.domains
          Platform     = "Web"
          CwLogEnabled = false
          CustomEvents = {
            Status = "DISABLED"
          }
          AppMonitorConfiguration = {
            AllowCookies      = false
            EnableXRay        = false
            GuestRoleArn      = aws_iam_role.rum_guest.arn
            IdentityPoolId    = aws_cognito_identity_pool.rum.id
            SessionSampleRate = var.session_sample_rate
            Telemetries       = ["errors", "performance", "http"]
          }
          DeobfuscationConfiguration = {
            JavaScriptSourceMaps = {
              Status = "ENABLED"
              S3Uri  = "s3://${aws_s3_bucket.source_maps.id}"
            }
          }
          Tags = [for key, value in var.tags : { Key = key, Value = value }]
        }
      }
    }
    Outputs = {
      AppMonitorId   = { Value = { "Fn::GetAtt" = ["AppMonitor", "Id"] } }
      AppMonitorName = { Value = { Ref = "AppMonitor" } }
    }
  })

  depends_on = [
    aws_cognito_identity_pool_roles_attachment.rum,
    aws_iam_role_policy.rum_guest,
    aws_s3_bucket_policy.source_maps,
  ]

  tags = var.tags
}
