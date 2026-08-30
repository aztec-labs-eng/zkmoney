# S3 bucket shaped for AWS-delivered access logs (ALB, CloudFront standard logging v2, WAF).
# SSE-S3, not a CMK — ALB log delivery cannot write through a KMS key.

resource "aws_s3_bucket" "this" {
  bucket = var.name

  # Logs are derived data; a tier teardown must not wedge on a non-empty bucket.
  force_destroy = true
}

resource "aws_s3_bucket_public_access_block" "this" {
  bucket = aws_s3_bucket.this.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "this" {
  bucket = aws_s3_bucket.this.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

# Set at creation: edge logs are the highest-volume objects in the estate.
resource "aws_s3_bucket_lifecycle_configuration" "this" {
  bucket = aws_s3_bucket.this.id

  rule {
    id     = "expire-logs"
    status = "Enabled"

    filter {}

    transition {
      days          = var.transition_ia_days
      storage_class = "STANDARD_IA"
    }

    expiration {
      days = var.expire_days
    }
  }
}

resource "aws_s3_bucket_policy" "this" {
  count = var.policy_json == null ? 0 : 1

  bucket = aws_s3_bucket.this.id
  policy = var.policy_json
}
