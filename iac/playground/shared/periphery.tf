resource "aws_kms_key" "etherplan" {
  description             = "Playground Etherplan dry plans"
  deletion_window_in_days = 30
  enable_key_rotation     = true

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_dynamodb_table" "etherplan" {
  name                        = "obsidion-plyg-etherplan"
  billing_mode                = "PAY_PER_REQUEST"
  hash_key                    = "PK"
  range_key                   = "SK"
  deletion_protection_enabled = true

  attribute {
    name = "PK"
    type = "S"
  }

  attribute {
    name = "SK"
    type = "S"
  }

  point_in_time_recovery {
    enabled = true
  }

  server_side_encryption {
    enabled = true
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket" "etherplan" {
  bucket = "obsidion-plyg-etherplan-${var.aws_account_id}"

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_public_access_block" "etherplan" {
  bucket                  = aws_s3_bucket.etherplan.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "etherplan" {
  bucket = aws_s3_bucket.etherplan.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_versioning" "etherplan" {
  bucket = aws_s3_bucket.etherplan.id
  versioning_configuration { status = "Enabled" }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "etherplan" {
  bucket = aws_s3_bucket.etherplan.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.etherplan.arn
    }
    bucket_key_enabled = true
  }
}

data "aws_iam_policy_document" "etherplan_bucket" {
  statement {
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.etherplan.arn, "${aws_s3_bucket.etherplan.arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }

  statement {
    effect    = "Deny"
    actions   = ["s3:DeleteObjectVersion"]
    resources = ["${aws_s3_bucket.etherplan.arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
  }
}

resource "aws_s3_bucket_policy" "etherplan" {
  bucket = aws_s3_bucket.etherplan.id
  policy = data.aws_iam_policy_document.etherplan_bucket.json
}

resource "aws_acm_certificate" "edge" {
  provider          = aws.us_east_1
  domain_name       = aws_acm_certificate.alb.domain_name
  validation_method = "DNS"
  lifecycle { create_before_destroy = true }
}

resource "aws_acm_certificate_validation" "edge" {
  provider        = aws.us_east_1
  certificate_arn = aws_acm_certificate.edge.arn
  # ACM reuses the validation CNAME for the same account and domain across regions.
  validation_record_fqdns = aws_acm_certificate_validation.alb.validation_record_fqdns
}

locals {
  manifest_host = "cdn.plyg.zk.money"
}

module "manifest" {
  source               = "../../modules/app-tier/modules/config-service"
  bucket_name          = "obsidion-plyg-manifest-${var.aws_account_id}"
  aliases              = [local.manifest_host]
  acm_certificate_arn  = aws_acm_certificate_validation.edge.certificate_arn
  public_object_prefix = "manifest/"
}

resource "aws_route53_record" "manifest" {
  for_each = toset(["A", "AAAA"])
  zone_id  = data.aws_route53_zone.plyg.zone_id
  name     = local.manifest_host
  type     = each.key
  alias {
    name                   = module.manifest.distribution_domain
    zone_id                = "Z2FDTNDATAQYW2"
    evaluate_target_health = false
  }
}
