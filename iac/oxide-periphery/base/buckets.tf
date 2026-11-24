# Two private buckets: Etherplan's plans, and the records the deployer publishes. The public app
# manifest is not here: it goes to the tier's config-service bucket under manifest/ (README.md).

locals {
  buckets = {
    etherplan = "zkmoney-etherplan-${var.environment}-${local.account_id}"
    records   = "zkmoney-periphery-records-${var.environment}-${local.account_id}"
  }
}

resource "aws_s3_bucket" "this" {
  for_each = local.buckets
  bucket   = each.value

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_public_access_block" "this" {
  for_each                = aws_s3_bucket.this
  bucket                  = each.value.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "this" {
  for_each = aws_s3_bucket.this
  bucket   = each.value.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_versioning" "this" {
  for_each = aws_s3_bucket.this
  bucket   = each.value.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "this" {
  for_each = aws_s3_bucket.this
  bucket   = each.value.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = each.key == "etherplan" ? "aws:kms" : "AES256"
      kms_master_key_id = each.key == "etherplan" ? aws_kms_key.etherplan.arn : null
    }
    bucket_key_enabled = each.key == "etherplan"
  }
}

# Etherplan asks for its plans to be kept. Versioning keeps every overwrite, and the deny on
# DeleteObjectVersion keeps anyone, admins included, from erasing a version.
data "aws_iam_policy_document" "bucket" {
  for_each = aws_s3_bucket.this

  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [each.value.arn, "${each.value.arn}/*"]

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

  dynamic "statement" {
    for_each = each.key == "etherplan" ? [1] : []
    content {
      sid       = "DenyVersionDeletion"
      effect    = "Deny"
      actions   = ["s3:DeleteObjectVersion"]
      resources = ["${each.value.arn}/*"]

      principals {
        type        = "*"
        identifiers = ["*"]
      }
    }
  }
}

resource "aws_s3_bucket_policy" "this" {
  for_each = aws_s3_bucket.this
  bucket   = each.value.id
  policy   = data.aws_iam_policy_document.bucket[each.key].json
}
